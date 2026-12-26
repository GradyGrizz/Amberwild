import XCTest

final class PioneersUITests: XCTestCase {
    override func setUpWithError() throws {
        continueAfterFailure = false
    }

    func testProfileAndLocalMatchSurviveRelaunch() {
        let app = XCUIApplication()
        app.launch()
        let game = app.webViews.firstMatch
        XCTAssertTrue(game.waitForExistence(timeout: 15))

        game.buttons["Profile"].tap()
        let settings = game.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Settings")).firstMatch
        XCTAssertTrue(settings.waitForExistence(timeout: 8))
        settings.tap()

        let name = game.textFields["Player name"]
        XCTAssertTrue(name.waitForExistence(timeout: 8))
        name.tap()
        let existing = name.value as? String
        name.typeText("Juniper")
        guard let editedName = name.value as? String, editedName != existing, editedName.contains("Juniper") else {
            XCTFail("The profile field did not receive the new text.")
            return
        }
        if app.buttons["Done"].exists && app.buttons["Done"].isHittable {
            app.buttons["Done"].tap()
        }
        let save = game.buttons["Save settings"]
        if !save.isHittable { game.swipeUp() }
        save.tap()
        XCTAssertTrue(game.staticTexts[editedName].waitForExistence(timeout: 8))

        game.buttons["Multiplayer"].tap()
        let start = game.buttons["Start local match"]
        XCTAssertTrue(start.waitForExistence(timeout: 8))
        if game.buttons["Resume"].exists {
            start.tap()
            game.buttons["Start new match"].tap()
        } else {
            start.tap()
        }
        let reveal = game.buttons["I’m ready"]
        XCTAssertTrue(reveal.waitForExistence(timeout: 8))

        app.terminate()
        app.launch()
        XCTAssertTrue(game.buttons["Profile"].waitForExistence(timeout: 15))
        game.buttons["Profile"].tap()
        XCTAssertTrue(game.staticTexts[editedName].waitForExistence(timeout: 8))
        game.buttons["Multiplayer"].tap()
        let resume = game.buttons["Resume"]
        XCTAssertTrue(resume.waitForExistence(timeout: 8))
        resume.tap()
        XCTAssertTrue(reveal.waitForExistence(timeout: 8))
        reveal.tap()
        XCTAssertTrue(game.buttons["Leave match"].waitForExistence(timeout: 15))
    }
}
