package com.rhbroberg.poolstatus.ui

import android.Manifest
import android.content.pm.PackageManager
import android.util.Size
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.camera.core.CameraSelector
import androidx.camera.core.ImageAnalysis
import androidx.camera.core.ImageProxy
import androidx.camera.core.Preview
import androidx.camera.core.resolutionselector.ResolutionSelector
import androidx.camera.core.resolutionselector.ResolutionStrategy
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.camera.view.PreviewView
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.ui.draw.clip
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.content.ContextCompat
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.google.mlkit.vision.barcode.BarcodeScanning
import com.google.mlkit.vision.barcode.common.Barcode
import com.google.mlkit.vision.common.InputImage
import com.rhbroberg.poolstatus.core.GuestLink
import com.rhbroberg.poolstatus.core.IPv4Network
import com.rhbroberg.poolstatus.core.NetworkScanner
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import java.util.concurrent.Executors

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun QrScanScreen(onFound: (GuestLink) -> Unit, onCancel: () -> Unit) {
    val context = LocalContext.current
    var granted by remember {
        mutableStateOf(ContextCompat.checkSelfPermission(context, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED)
    }
    var problem by remember { mutableStateOf<String?>(null) }
    var pasted by remember { mutableStateOf("") }
    val launcher = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted = it }
    LaunchedEffect(Unit) {
        if (!granted) launcher.launch(Manifest.permission.CAMERA)
    }

    fun take(text: String) {
        val link = GuestLink.parse(text)
        if (link == null) problem = "That isn’t a Pool Status guest code."
        else onFound(link)
    }

    Scaffold(
        containerColor = MaterialTheme.colorScheme.background,
        topBar = {
            PoolTopBar(title = { Text("Scan QR Code") }, navigationIcon = { TextButton(onClick = onCancel) { Text("Cancel") } })
        }
    ) { padding ->
        Column(Modifier.padding(padding).fillMaxSize()) {
            Box(Modifier.weight(1f).fillMaxWidth().background(Color.Black), contentAlignment = Alignment.Center) {
                when {
                    granted -> CameraPreview(onText = ::take)
                    else -> Text("Allow the camera, or paste the guest’s link below.", color = MaterialTheme.colorScheme.onPrimary)
                }
            }
            Column(
                Modifier.padding(16.dp).clip(RoundedCornerShape(CardCorner)).background(poolCardColor()).padding(14.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                Text(problem ?: "Point the camera at the guest QR code an admin shared.", color = if (problem != null) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurface)
                OutlinedTextField(pasted, { pasted = it }, label = { Text("Guest QR / join link") }, modifier = Modifier.fillMaxWidth().testTag("scan-paste"))
                Button(onClick = { take(pasted) }, enabled = pasted.isNotBlank(), modifier = Modifier.fillMaxWidth().testTag("scan-paste-open")) { Text("Open Link") }
            }
        }
    }
}

@Composable
private fun CameraPreview(onText: (String) -> Unit) {
    val context = LocalContext.current
    val lifecycleOwner = LocalLifecycleOwner.current
    val previewView = remember { PreviewView(context) }
    val executor = remember { Executors.newSingleThreadExecutor() }
    DisposableEffect(lifecycleOwner) {
        val providerFuture = ProcessCameraProvider.getInstance(context)
        val listener = Runnable {
            val provider = providerFuture.get()
            val preview = Preview.Builder().build().also { it.setSurfaceProvider(previewView.surfaceProvider) }
            val analysis = ImageAnalysis.Builder()
                .setResolutionSelector(
                    ResolutionSelector.Builder()
                        .setResolutionStrategy(ResolutionStrategy(Size(1280, 720), ResolutionStrategy.FALLBACK_RULE_CLOSEST_HIGHER_THEN_LOWER))
                        .build()
                )
                .setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST)
                .build()
            analysis.setAnalyzer(executor, QrAnalyzer(onText))
            val _ = runCatching {
                provider.unbindAll()
                provider.bindToLifecycle(lifecycleOwner, CameraSelector.DEFAULT_BACK_CAMERA, preview, analysis)
            }
        }
        providerFuture.addListener(listener, ContextCompat.getMainExecutor(context))
        onDispose {
            val _ = runCatching { providerFuture.get().unbindAll() }
            executor.shutdown()
        }
    }
    AndroidView(factory = { previewView }, modifier = Modifier.fillMaxSize().testTag("qr-camera"))
}

private class QrAnalyzer(private val onText: (String) -> Unit) : ImageAnalysis.Analyzer {
    private val scanner = BarcodeScanning.getClient()
    @Volatile private var found = false

    @androidx.annotation.OptIn(androidx.camera.core.ExperimentalGetImage::class)
    override fun analyze(imageProxy: ImageProxy) {
        val media = imageProxy.image
        if (media == null || found) {
            imageProxy.close()
            return
        }
        val image = InputImage.fromMediaImage(media, imageProxy.imageInfo.rotationDegrees)
        scanner.process(image)
            .addOnSuccessListener { barcodes ->
                val value = barcodes.firstOrNull { it.format == Barcode.FORMAT_QR_CODE }?.rawValue
                if (!value.isNullOrBlank() && !found) {
                    found = true
                    onText(value)
                }
            }
            .addOnCompleteListener { imageProxy.close() }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun NetworkScanScreen(onChoose: (String) -> Unit, onCancel: () -> Unit) {
    var network by remember { mutableStateOf(IPv4Network.device()?.toString().orEmpty()) }
    var portText by remember { mutableStateOf("3000") }
    var timeoutText by remember { mutableStateOf("1.5") }
    var scanning by remember { mutableStateOf(false) }
    var checked by remember { mutableIntStateOf(0) }
    var total by remember { mutableIntStateOf(0) }
    var found by remember { mutableStateOf(listOf<NetworkScanner.FoundServer>()) }
    var problem by remember { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()
    var job by remember { mutableStateOf<Job?>(null) }

    fun parsed(): IPv4Network? = IPv4Network.parseCidr(network)
    val port = portText.toIntOrNull()?.takeIf { it in 1..65535 }
    val timeoutMs = ((timeoutText.toDoubleOrNull() ?: 1.5) * 1000).toLong().coerceIn(500, 10_000)

    Scaffold(
        containerColor = MaterialTheme.colorScheme.background,
        topBar = {
        PoolTopBar(
            title = { Text("Scan Network") },
            navigationIcon = { TextButton(onClick = { job?.cancel(); onCancel() }) { Text("Cancel") } },
            actions = {
                if (scanning) TextButton(onClick = { job?.cancel(); scanning = false }) { Text("Stop") }
                else TextButton(onClick = {
                    val parsed = parsed()
                    problem = when {
                        parsed == null -> "The network is an address and prefix, like 192.168.1.0/24."
                        parsed.hostCount > IPv4Network.MAX_HOSTS -> "Scan a /22 or smaller."
                        port == null -> "The port is a number from 1 to 65535."
                        else -> null
                    }
                    if (problem == null && parsed != null && port != null) {
                        scanning = true
                        found = emptyList()
                        job = scope.launch {
                            val scanner = NetworkScanner()
                            scanner.scan(parsed, port, timeoutMs)
                            found = scanner.found
                            checked = scanner.checked
                            total = scanner.total
                            scanning = false
                        }
                    }
                }, modifier = Modifier.testTag("scan-start")) { Text("Scan") }
            }
        )
    }) { padding ->
        Column(
            Modifier.padding(padding).padding(16.dp).verticalScroll(rememberScrollState()),
            verticalArrangement = Arrangement.spacedBy(12.dp)
        ) {
            OutlinedTextField(network, { network = it }, label = { Text("Network") }, placeholder = { Text("192.168.1.0/24") }, modifier = Modifier.fillMaxWidth().testTag("scan-network"))
            OutlinedTextField(portText, { portText = it }, label = { Text("Port") }, modifier = Modifier.fillMaxWidth().testTag("scan-port"))
            OutlinedTextField(timeoutText, { timeoutText = it }, label = { Text("Timeout seconds") }, modifier = Modifier.fillMaxWidth())
            problem?.let { Text(it) }
            if (scanning) {
                LinearProgressIndicator(Modifier.fillMaxWidth())
                Text("Looking for pool servers…")
            }
            Text("Servers Found", style = MaterialTheme.typography.titleMedium)
            found.forEach { server ->
                Column(
                    Modifier.fillMaxWidth().clip(RoundedCornerShape(TileCorner)).background(poolCardColor())
                        .clickable { onChoose(server.address) }.padding(14.dp).testTag("found-${server.address}")
                ) {
                    Text(server.address, style = MaterialTheme.typography.titleSmall)
                    Text(server.version, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
            }
            if (!scanning && found.isEmpty() && total > 0) {
                Text("No pool server answered on port $port at any of $total addresses.")
            }
        }
    }
}
