import XCTest

final class PioneersUITests: XCTestCase {
    override func setUpWithError() throws {
        continueAfterFailure = false
    }

    func testLocalMatchSurvivesRelaunch() throws {
        let app = XCUIApplication()
        app.launch()
        let game = app.webViews.firstMatch
        XCTAssertTrue(game.waitForExistence(timeout: 15))

        let multiplayer = game.buttons["Multiplayer"].firstMatch
        XCTAssertTrue(multiplayer.waitForExistence(timeout: 15))
        multiplayer.tap()
        let start = game.buttons["Start local match"]
        let resume = game.buttons["Resume"]
        XCTAssertTrue(start.waitForExistence(timeout: 20))
        try XCTSkipIf(resume.exists, "Use a fresh simulator to test starting a local match.")

        let map = game.buttons["Longreach"]
        XCTAssertTrue(map.waitForExistence(timeout: 15))
        map.tap()
        start.tap()

        let reveal = game.buttons["I’m ready"]
        XCTAssertTrue(reveal.waitForExistence(timeout: 20))

        app.terminate()
        app.launch()
        XCTAssertTrue(multiplayer.waitForExistence(timeout: 20))
        multiplayer.tap()
        XCTAssertTrue(resume.waitForExistence(timeout: 20))
        resume.tap()
        XCTAssertTrue(reveal.waitForExistence(timeout: 20))
        reveal.tap()
        XCTAssertTrue(game.buttons["Leave match"].waitForExistence(timeout: 20))
        XCTAssertTrue(game.staticTexts["Longreach"].waitForExistence(timeout: 15))
    }
}
