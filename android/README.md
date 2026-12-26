# Pool Status for Android

The Android app has the same features as the iOS Pool Status app: several pools, each with its
own sign-in; the dashboard with temperatures, tasks, weather and heating estimates; equipment
and water flow; the Nest-style thermostat; temperature and salt history; the controller panel;
the event log; guest QR links; and, for admins, accounts, server maintenance, heating estimates,
reprocessing and sign-in services.

The models, REST client and stores live in `app/src/main/java/com/rhbroberg/poolstatus/core`.
The Compose screens are in `ui`. Adding a pool can scan a guest QR code with the camera or
search the phone’s Wi‑Fi subnet. Unit tests use a MockWebServer; UI tests drive the app against
an in-process pretend server, as the iOS UI tests do.

## Build

Gradle 8.10 needs JDK 17–22. Android Studio’s current JBR is newer, so point `JAVA_HOME` at
Homebrew OpenJDK 22 when building from the command line:

    export JAVA_HOME="/opt/homebrew/opt/openjdk@22"
    export ANDROID_HOME="$HOME/Library/Android/sdk"
    ./gradlew assembleDebug

Open `android/` in Android Studio to run on a device or emulator.

## Tests

    ./scripts/test.sh                 # unit tests
    ./gradlew connectedDebugAndroidTest   # UI tests, emulator running

## Trying it against a server

From the emulator, the Mac is `10.0.2.2`.

- Simulated local stack (`cd ../docker && make sim`): `10.0.2.2:3000` or `https://10.0.2.2:8443`
- Raspberry Pi production server: `pool.mystic.onthegrid.net`

A fresh database has `admin` / `admin`, which must be renamed before it can change anything.
