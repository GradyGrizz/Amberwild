# Pioneer Lands for iOS

Pioneer Lands is an iPhone and iPad app for iOS 17 or later. The Xcode project packages the repository’s game code, maps, art, and sounds into the app. Solo and four-player pass-and-play work offline. The same game source also powers the GitHub Pages version.

## Run it in Xcode

1. Clone the whole repository on a Mac and open `ios/Pioneers.xcodeproj`.
2. Select the **Pioneers** scheme and an iPhone simulator. Press **Run** to play. On a fresh simulator, press **Test** to check that a new match survives reopening the app.
3. To install on your own iPhone, choose your team in the **Pioneers** target’s **Signing & Capabilities**, enable automatic signing, and choose the connected device as the run destination. The default bundle ID is `io.github.gradygrizz.pioneers`. Use an identifier that your team can register and keep it consistent across releases.

## Send a build to TestFlight

### Upload from GitHub Actions

1. Register `io.github.gradygrizz.pioneers` in Apple Developer and create the iOS app record with that bundle ID in App Store Connect. Use your chosen public name for the app record.
2. In App Store Connect, open **Users and Access → Integrations → App Store Connect API → Team Keys**. Request API access if prompted. Generate a team key with the **Admin** role for distribution signing. Download the `.p8` file and keep it private.
3. On GitHub, open **Settings → Secrets and variables → Actions** for this repository. Under **Secrets**, add these as four separate repository secrets.

   | Name | Value |
   | --- | --- |
   | `APPLE_TEAM_ID` | The Team ID copied exactly from your Apple Developer membership details. |
   | `ASC_KEY_ID` | The Key ID for the team API key you generated. |
   | `ASC_ISSUER_ID` | The Issuer ID shown on the Team Keys page. |
   | `ASC_PRIVATE_KEY` | The complete text of the `.p8` file, including both `BEGIN PRIVATE KEY` and `END PRIVATE KEY` lines. |

4. Open **Actions → TestFlight → Run workflow**, select **main**, and choose **upload**. The hosted Mac archives the app, asks Xcode to sign for distribution, and uploads to Apple. Selecting **verify** checks the archive without an upload. Each run and rerun has its own build number.
5. Wait for the build to finish processing in **App Store Connect → Apps → your app → TestFlight**. Complete any Apple prompts, then add the build to a testing group. For friends outside your App Store Connect team, submit the first build for Beta App Review and share the invite link or send email invites after approval.

For a new upload, fill in **what_to_test** to publish testing instructions after Apple processes the build. Optionally enter the exact existing tester group under **beta_group** to add the build to it. Apple decides whether an external build needs Beta App Review.

For a build that has already been uploaded, use **Actions → TestFlight Beta → Run workflow** on **main** and enter the build number and notes. You can specify a group or provide **previous_build** to add the new build to the earlier build’s groups. This workflow uses the same App Store Connect API key. If Apple takes longer to process an upload, you can run **TestFlight Beta** for that build number later.

The iOS app uses Apple-provided HTTPS and file protection. Its `Info.plist` declares that it uses no non-exempt encryption. Revisit that setting if the app adds encryption beyond Apple’s system services. For an older upload missing this declaration, select **confirm_exempt_encryption** after checking the build’s encryption use. Select **submit_for_beta_review** when assigning an external group if you want the workflow to submit the build when Apple requires review.

For an online beta, set the [Cloudflare account variable and API token](../multiplayer/README.md), then choose **upload_online**. The workflow deploys the room server, checks a live match, and passes the server hostname to the app. You can also point a regular **upload** at an existing server by setting the `PIONEERS_ROOM_HOST` repository variable to its HTTPS hostname, without the scheme.

### Upload from Xcode on a Mac

Use Xcode 27 or later with the iOS 27 SDK or later. Select a generic iOS device, choose **Product → Archive**, and upload from Organizer using **Distribute App → App Store Connect**. Increment the build number for subsequent uploads.

GitHub stores the source code and serves the browser edition. Apple hosts and distributes the uploaded iOS app through TestFlight. Each installed copy has its own bundled game, so changes reach testers when you upload another build. Solo and pass-and-play run without a room server.

The iOS app saves your profile, preferences, solo match, pass-and-play match, and match history in its Application Support folder. Updates with the same app identity retain that data. Safari and Home Screen saves are separate. Online rooms keep their state on a separate server and save a room credential on each device so players can reconnect.

To enable online rooms in a TestFlight build, [deploy the room server](../multiplayer/README.md) and set `PIONEERS_ROOM_HOST` in `Pioneers/Pioneers.xcconfig` to its HTTPS hostname. The archive includes a privacy manifest for the display name shared with other players in a room.

- [Apple’s TestFlight guide](https://developer.apple.com/testflight/)
- [Apple’s App Store Connect upload guide](https://developer.apple.com/help/app-store-connect/manage-builds/upload-builds)
