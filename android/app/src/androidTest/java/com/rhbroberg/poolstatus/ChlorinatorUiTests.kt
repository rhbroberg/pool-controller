package com.rhbroberg.poolstatus

import android.content.Context
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.test.core.app.ApplicationProvider
import androidx.test.espresso.Espresso
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.rhbroberg.poolstatus.core.*
import com.rhbroberg.poolstatus.preview.FakePoolServer
import com.rhbroberg.poolstatus.preview.PreviewSupport
import com.rhbroberg.poolstatus.ui.ChlorinatorSaves
import com.rhbroberg.poolstatus.ui.SetpointSaves
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class ChlorinatorUiTests {
    @get:Rule
    val compose = createAndroidComposeRule<MainActivity>()

    private val app get() = ApplicationProvider.getApplicationContext<PoolStatusApp>()
    private val raise get() = compose.onNodeWithContentDescription("Raise the chlorinator setpoint")
    private val lower get() = compose.onNodeWithContentDescription("Lower the chlorinator setpoint")
    private val slider get() = compose.onNodeWithContentDescription("Chlorinator output")

    private fun writes() = synchronized(FakePoolServer.chlorinatorWrites) {
        FakePoolServer.chlorinatorWrites.toList()
    }

    private fun start(initial: Int? = 70, viewer: Boolean = false, available: Boolean = true, operator: Boolean = false) {
        FakePoolServer.resetChlorinator(initial)
        FakePoolServer.chlorinatorAvailable = available
        SetpointSaves.error.value = null
        PreviewSupport.reset = true
        PreviewSupport.seedSites = true
        PreviewSupport.seedTasks = false
        PreviewSupport.seedExpired = false
        compose.runOnUiThread {
            app.session.close()
            if (viewer || operator) {
                val prefs = app.getSharedPreferences("ChlorinatorViewerTests", Context.MODE_PRIVATE)
                prefs.edit().clear().commit()
                val sites = SiteStore(prefs)
                val site = sites.add("Home", "home.test:3000")
                val credentials = if (operator)
                    Credentials("guest", FakePoolServer.token("guest"), AccountRole.USER)
                else Credentials("viewer", FakePoolServer.token("viewer"), AccountRole.VIEWER)
                sites.credentialStore(site.id).save(credentials)
                sites.note(credentials, site.id)
                sites.activate(site)
                val http = FakePoolServer.client()
                app.session = SiteSession(app, sites, http) { selected ->
                    val store = sites.credentialStore(selected.id)
                    val client = StatusClient(selected.address, http, credentials.token)
                    StatusStore(selected.address, AuthSession(client, store), http, enableLive = false)
                }
            } else {
                app.session = PreviewSupport.makeSession(app)
            }
        }
        compose.activityRule.scenario.recreate()
        compose.waitUntil(10_000) {
            compose.onAllNodesWithText("Tasks").fetchSemanticsNodes().isNotEmpty()
        }
        compose.onNodeWithText("Equipment").performClick()
        compose.waitUntil(10_000) {
            compose.onAllNodesWithText("Super Chlorinate").fetchSemanticsNodes().isNotEmpty()
        }
        if (available) {
            val description = if (initial == null) "Chlorinator Setpoint" else "Chlorinator Setpoint, $initial%"
            compose.waitUntil(10_000) {
                compose.onAllNodesWithContentDescription(description).fetchSemanticsNodes().isNotEmpty()
            }
        }
    }

    @After
    fun cleanUp() {
        FakePoolServer.resetChlorinator()
        SetpointSaves.error.value = null
    }

    private fun open(value: Int? = 70) {
        val description = if (value == null) "Chlorinator Setpoint" else "Chlorinator Setpoint, $value%"
        compose.onNodeWithContentDescription(description).performScrollTo().performClick()
        compose.onNodeWithText("Chlorinator Setpoint").assertIsDisplayed()
    }

    private fun dialogValue(text: String) {
        compose.onNode(hasText(text) and hasAnyAncestor(isDialog())).assertIsDisplayed()
    }

    private fun setSlider(percent: Float) {
        slider.performSemanticsAction(SemanticsActions.SetProgress) { it(percent) }
    }

    private fun waitForTarget(percent: Int) {
        compose.waitUntil(10_000) {
            val store = app.session.store
            store?.state?.value?.chlorinator?.setpoint == percent &&
                store?.let { ChlorinatorSaves.pending(it) } == null
        }
        compose.onNodeWithText("Chlorinator target $percent%").performScrollTo().assertIsDisplayed()
        compose.onNodeWithContentDescription("Chlorinator Setpoint, $percent%").performScrollTo().assertIsDisplayed()
    }

    @Test
    fun savesTheFinalValueOnlyWhenDone() {
        start()
        compose.onNodeWithText("Chlorinator target 70%").performScrollTo().assertIsDisplayed()
        open()
        raise.performClick()
        raise.performClick()
        lower.performClick()
        dialogValue("75%")
        assertEquals(emptyList<Int>(), writes())

        compose.onNodeWithText("Done").performClick()
        compose.onNodeWithText("Chlorinator Setpoint").assertDoesNotExist()
        waitForTarget(75)
        assertEquals(listOf(75), writes())
        assertTrue(FakePoolServer.superChlorinateWrites.isEmpty())
    }

    @Test
    fun backSavesAndUnchangedValuesSendNothing() {
        start()
        open()
        compose.onNodeWithText("Done").performClick()
        open()
        raise.performClick()
        lower.performClick()
        compose.onNodeWithText("Done").performClick()
        assertEquals(emptyList<Int>(), writes())

        open()
        lower.performClick()
        Espresso.pressBack()
        waitForTarget(65)
        assertEquals(listOf(65), writes())
    }

    @Test
    fun sliderRoundsToFivePercentAndRespectsLimits() {
        start()
        open()
        setSlider(43f)
        dialogValue("45%")
        setSlider(0f)
        dialogValue("0%")
        lower.assertIsNotEnabled()
        raise.assertIsEnabled()
        setSlider(100f)
        dialogValue("100%")
        raise.assertIsNotEnabled()
        lower.assertIsEnabled()
        assertEquals(emptyList<Int>(), writes())

        setSlider(0f)
        compose.onNodeWithText("Done").performClick()
        waitForTarget(0)
        assertEquals(listOf(0), writes())
    }

    @Test
    fun recreatingTheActivityKeepsTheDraftUntilClosing() {
        start()
        open()
        raise.performClick()
        compose.activityRule.scenario.recreate()
        dialogValue("75%")
        assertEquals(emptyList<Int>(), writes())
        compose.onNodeWithText("Done").performClick()
        waitForTarget(75)
        assertEquals(listOf(75), writes())
    }

    @Test
    fun liveChangesDoNotReplaceAnEditedDraft() {
        start()
        open()
        FakePoolServer.chlorinator = 60
        runBlocking { app.session.store!!.refresh() }
        dialogValue("60%")

        raise.performClick()
        dialogValue("65%")
        FakePoolServer.chlorinator = 50
        runBlocking { app.session.store!!.refresh() }
        dialogValue("65%")
        assertEquals(emptyList<Int>(), writes())

        compose.onNodeWithText("Done").performClick()
        waitForTarget(65)
        assertEquals(listOf(65), writes())
    }

    @Test
    fun failedSaveShowsAnErrorAndThePreviousValue() {
        start()
        FakePoolServer.chlorinatorFailure = true
        open()
        raise.performClick()
        compose.onNodeWithText("Done").performClick()
        compose.waitUntil(10_000) {
            compose.onAllNodesWithText("Couldn’t save the setpoint").fetchSemanticsNodes().isNotEmpty()
        }
        compose.onNodeWithText("Panel silent").assertIsDisplayed()
        compose.onNodeWithText("OK").performClick()
        waitForTarget(70)
        assertEquals(listOf(75), writes())
    }

    @Test
    fun viewerCanSeeButCannotChangeTheSetpoint() {
        start(viewer = true)
        open()
        dialogValue("70%")
        raise.assertIsNotEnabled()
        lower.assertIsNotEnabled()
        slider.assertIsNotEnabled()
        compose.onNodeWithText("Only an administrator can change the chlorinator setpoint.", substring = true)
            .assertIsDisplayed()
        compose.onNodeWithText("Done").performClick()
        assertEquals(emptyList<Int>(), writes())
    }

    @Test
    fun operatorCanSeeTheSetpointAndUseSuperChlorinate() {
        start(operator = true)
        open()
        dialogValue("70%")
        raise.assertIsNotEnabled()
        lower.assertIsNotEnabled()
        slider.assertIsNotEnabled()
        compose.onNodeWithText("Only an administrator can change the chlorinator setpoint.", substring = true)
            .assertIsDisplayed()
        compose.onNodeWithText("Done").performClick()
        assertEquals(emptyList<Int>(), writes())

        compose.onNodeWithText("Super Chlorinate").performScrollTo().performClick()
        compose.onNodeWithText("Start super chlorinating?").assertIsDisplayed()
        compose.onNodeWithText("Cancel").performClick()
    }

    @Test
    fun unknownValueCanBeSetWithTheSlider() {
        start(initial = null)
        compose.onNodeWithText("Chlorinator target unknown").performScrollTo().assertIsDisplayed()
        open(null)
        dialogValue("—")
        raise.assertIsNotEnabled()
        lower.assertIsNotEnabled()
        setSlider(40f)
        compose.onNodeWithText("Done").performClick()
        waitForTarget(40)
        assertEquals(listOf(40), writes())
    }

    @Test
    fun superChlorinateStillAsksForConfirmation() {
        start()
        compose.onNodeWithText("Super Chlorinate").performScrollTo().performClick()
        compose.onNodeWithText("Start super chlorinating?").assertIsDisplayed()
        compose.onNodeWithText("Cancel").performClick()
        assertEquals(emptyList<Int>(), writes())
        assertTrue(FakePoolServer.superChlorinateWrites.isEmpty())
    }

    @Test
    fun olderServerHidesTheChlorinatorControl() {
        start(available = false)
        compose.waitUntil(10_000) { app.session.store?.state?.value?.isConnected == true }
        compose.onAllNodes(hasContentDescription("Chlorinator Setpoint", substring = true)).assertCountEquals(0)
        compose.onNodeWithText("The chlorinator’s salt over time").performScrollTo().assertIsDisplayed()
    }
}
