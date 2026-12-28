import XCTest

final class PioneersUITests: XCTestCase {
    override func setUpWithError() throws {
        continueAfterFailure = false
    }

    func testSoloMatchSurvivesRelaunch() throws {
        let app = XCUIApplication()
        app.launch()
        let game = app.webViews.firstMatch
        XCTAssertTrue(game.waitForExistence(timeout: 15))

        let multiplayer = game.buttons["Multiplayer"].firstMatch
        XCTAssertTrue(multiplayer.waitForExistence(timeout: 15))
        multiplayer.tap()
        XCTAssertTrue(game.staticTexts["Multiplayer"].firstMatch.exists)
        XCTAssertFalse(game.buttons["Start local match"].exists)

        let solo = game.buttons["Solo"].firstMatch
        solo.tap()
        let start = game.buttons["Start solo match"]
        let resume = game.buttons["Resume"]
        XCTAssertTrue(start.waitForExistence(timeout: 20))
        try XCTSkipIf(resume.exists, "Use a fresh simulator to test starting a solo match.")

        start.tap()
        let confirm = game.buttons["Start match"]
        XCTAssertTrue(confirm.waitForExistence(timeout: 20))
        confirm.tap()
        let leave = game.buttons["Leave match"]
        XCTAssertTrue(leave.waitForExistence(timeout: 20))

        app.terminate()
        app.launch()
        XCTAssertTrue(solo.waitForExistence(timeout: 20))
        solo.tap()
        XCTAssertTrue(resume.waitForExistence(timeout: 20))
        resume.tap()
        XCTAssertTrue(leave.waitForExistence(timeout: 20))
    }
}
