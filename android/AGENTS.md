# Android Pool Status

Kotlin / Jetpack Compose app with the same features as iOS Pool Status. Parent map: [`../AGENTS.md`](../AGENTS.md).

## Tech stack

- Kotlin 2.5, Compose, OkHttp, kotlinx.serialization
- Gradle 9.9.4, Android Gradle Plugin 9.5.3, compile/target SDK 37, min SDK 26, Java 17
- Unit tests: JVM + Robolectric + MockWebServer
- UI tests: emulator + in-process pretend server (`preview/FakePoolServer.kt`)

## Layout

| Path | Role |
| --- | --- |
| `app/src/main/java/com/rhbroberg/poolstatus/MainActivity.kt` | Activity entry |
| `.../PoolStatusApp.kt` | Application; owns the site session |
| `.../core/` | Models, `StatusClient`, stores, auth — **API lives here** |
| `.../ui/` | Compose screens |
| `.../preview/` | Fakes for previews and UI tests |
| `app/src/test/` | Unit tests |
| `app/src/androidTest/` | Instrumented UI tests |
| `app/src/sharedTest/` | Scenarios shared by unit and UI tests |
| `scripts/test.sh` | Unit tests |

## Entry points

```bash
export JAVA_HOME="/opt/homebrew/opt/openjdk@22"
export ANDROID_HOME="$HOME/Library/Android/sdk"
./gradlew assembleDebug
./scripts/test.sh
./gradlew connectedDebugAndroidTest   # emulator running
```

Open `android/` in Android Studio to run on a device or emulator. From the emulator the Mac is `10.0.2.2` (`10.0.2.2:3000` or `https://10.0.2.2:8443` for `make sim`).

## Shared APIs — do not recreate

Use `core/StatusClient.kt` for REST and its `liveUrl()` for Socket.IO. Do not add a second OkHttp API client.

- Base path: `rhbroberg/pool-api/1.0.0` (`StatusClient.API_PATH`)
- Auth: JWT in `x-auth`
- Always send `Content-Type: application/json`
- Live: `/socket.io/` Engine.IO 4 websocket; same token
- Full contract: [`../server/api/openapi.yaml`](../server/api/openapi.yaml)

Add new endpoints as methods on `StatusClient`, matching iOS `StatusClient` and web `Client` when those already exist. Screens talk to stores in `core/Stores.kt`, not raw HTTP.

## Ignore

`.gradle/`, `.kotlin/`, `build/`, `app/build/`, `local.properties`, `.idea/`, `*.iml`, `coverage/`, `*.apk`, `*.aab`

Gradle wrapper files are tooling, not app source.

## Related

[`../server/AGENTS.md`](../server/AGENTS.md) · [`../ios/AGENTS.md`](../ios/AGENTS.md) · `README.md`
