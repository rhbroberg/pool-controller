import XCTest

@MainActor
final class ChlorinatorUITests: XCTestCase {
    private let timeout: TimeInterval = 10

    func testSavesTheChlorinatorOnlyWhenTheSheetCloses() {
        let app = launchEquipment()
        let control = app.buttons["Chlorinator Setpoint"]
        XCTAssertEqual(control.value as? String, "70%")
        control.tap()

        let sheet = app.navigationBars["Chlorinator Setpoint"]
        XCTAssertTrue(sheet.waitForExistence(timeout: timeout))
        XCTAssertFalse(app.alerts.firstMatch.exists, "opening the setpoint does not start Super Chlorinate")

        let stepper = app.steppers.firstMatch
        XCTAssertTrue(stepper.waitForExistence(timeout: timeout))
        stepper.buttons.element(boundBy: 0).tap()
        XCTAssertTrue(wait(for: app.sliders["Chlorinator output"], value: "65%"))
        stepper.buttons.element(boundBy: 0).tap()
        XCTAssertTrue(wait(for: app.sliders["Chlorinator output"], value: "60%"))
        stepper.buttons.element(boundBy: 1).tap()
        XCTAssertTrue(wait(for: app.sliders["Chlorinator output"], value: "65%"))

        sheet.buttons["Done"].tap()
        XCTAssertTrue(wait(for: control, value: "65%"))
        XCTAssertTrue(app.staticTexts["Chlorinator target 65%"].waitForExistence(timeout: timeout))

        control.tap()
        XCTAssertTrue(sheet.waitForExistence(timeout: timeout))
        XCTAssertTrue(wait(for: app.sliders["Chlorinator output"], value: "65%"))
        app.sliders["Chlorinator output"].adjust(toNormalizedSliderPosition: 0)
        XCTAssertTrue(wait(for: app.sliders["Chlorinator output"], value: "0%"))
        sheet.buttons["Done"].tap()
        XCTAssertTrue(wait(for: control, value: "0%"))
    }

    func testShowsAnErrorAndKeepsThePreviousValueWhenSavingFails() {
        let app = launchEquipment(["-uiTestChlorinatorFailure"])
        let control = app.buttons["Chlorinator Setpoint"]
        control.tap()
        let sheet = app.navigationBars["Chlorinator Setpoint"]
        XCTAssertTrue(sheet.waitForExistence(timeout: timeout))
        app.steppers.firstMatch.buttons.element(boundBy: 1).tap()
        XCTAssertTrue(wait(for: app.sliders["Chlorinator output"], value: "75%"))
        sheet.buttons["Done"].tap()

        let alert = app.alerts["Couldn’t save the chlorinator setpoint"]
        XCTAssertTrue(alert.waitForExistence(timeout: timeout))
        alert.buttons["OK"].tap()
        XCTAssertTrue(wait(for: control, value: "70%"))
    }

    func testViewerCanSeeButNotChangeTheChlorinator() {
        _ = assertReadOnly("-uiTestViewer")
    }

    func testOperatorCanSeeTheSetpointAndUseSuperChlorinate() {
        let app = assertReadOnly("-uiTestOperator")
        let main = app.switches["Super Chlorinate"]
        XCTAssertTrue(main.waitForExistence(timeout: timeout))
        XCTAssertTrue(main.isEnabled)
        main.tap()
        XCTAssertTrue(app.staticTexts["Start super chlorinating?"].waitForExistence(timeout: timeout))
    }

    private func assertReadOnly(_ argument: String) -> XCUIApplication {
        let app = launchEquipment([argument])
        app.buttons["Chlorinator Setpoint"].tap()
        let sheet = app.navigationBars["Chlorinator Setpoint"]
        XCTAssertTrue(sheet.waitForExistence(timeout: timeout))
        XCTAssertTrue(wait(for: app.sliders["Chlorinator output"], value: "70%"))
        XCTAssertFalse(app.steppers.firstMatch.isEnabled)
        XCTAssertFalse(app.sliders["Chlorinator output"].isEnabled)
        sheet.buttons["Done"].tap()
        XCTAssertTrue(wait(for: app.buttons["Chlorinator Setpoint"], value: "70%"))
        return app
    }

    private func launchEquipment(_ extra: [String] = []) -> XCUIApplication {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchArguments = ["-uiTesting", "-uiTestReset", "-uiTestSites"] + extra
        app.launch()
        let equipment = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Equipment")).firstMatch
        XCTAssertTrue(equipment.waitForExistence(timeout: timeout))
        equipment.tap()
        XCTAssertTrue(app.navigationBars["Equipment"].waitForExistence(timeout: timeout))
        let control = app.buttons["Chlorinator Setpoint"]
        _ = control.waitForExistence(timeout: timeout)
        for _ in 0..<6 where !(control.exists && control.isHittable) {
            app.swipeUp()
        }
        XCTAssertTrue(control.exists)
        return app
    }

    private func wait(for element: XCUIElement, value: String) -> Bool {
        let predicate = NSPredicate(format: "exists == true AND value == %@", value)
        return XCTWaiter.wait(for: [XCTNSPredicateExpectation(predicate: predicate, object: element)], timeout: timeout) == .completed
    }
}
