# Pioneers for iOS

Pioneers is an iPhone and iPad app for iOS 17 or later. The Xcode project packages the repository’s game code, maps, art, and sounds into the app. Solo and four-player pass-and-play work offline. The same game source also powers the GitHub Pages version.

## Run it in Xcode

1. Clone the whole repository on a Mac and open `ios/Pioneers.xcodeproj`.
2. Select the **Pioneers** scheme and an iPhone simulator. Press **Run** to play. On a fresh simulator, press **Test** to check that a new match survives reopening the app.
3. To install on your own iPhone, choose your team in the **Pioneers** target’s **Signing & Capabilities**, enable automatic signing, and choose the connected device as the run destination. The default bundle ID is `io.github.gradygrizz.pioneers`. Use an identifier that your team can register and keep it consistent across releases.

## Send a build to TestFlight

TestFlight is included with Apple Developer Program membership. Create the app in App Store Connect using the bundle ID from Xcode. In a current Xcode version accepted by App Store Connect, select a generic iOS device, choose **Product → Archive**, and upload from Organizer using **Distribute App → App Store Connect**. After Apple processes the upload, add the build to a TestFlight testing group. External testing may require Beta App Review. Increment the Xcode build number for subsequent uploads.

GitHub stores the source code and serves the browser edition. Apple hosts and distributes the uploaded iOS app through TestFlight. Each installed copy has its own bundled game, so changes reach testers when you upload another build. Solo and pass-and-play run without a room server.

The iOS app saves your profile, preferences, solo match, pass-and-play match, and match history in its Application Support folder. Updates with the same app identity retain that data. Safari and Home Screen saves are separate. Online rooms keep their state on a separate server and save a room credential on each device so players can reconnect.

To enable online rooms in a TestFlight build, [deploy the room server](../multiplayer/README.md) and set `PIONEERS_ROOM_HOST` in `Pioneers/Pioneers.xcconfig` to its HTTPS hostname. The archive includes a privacy manifest for the display name shared with other players in a room.

- [Apple’s TestFlight guide](https://developer.apple.com/testflight/)
- [Apple’s App Store Connect upload guide](https://developer.apple.com/help/app-store-connect/manage-builds/upload-builds)
