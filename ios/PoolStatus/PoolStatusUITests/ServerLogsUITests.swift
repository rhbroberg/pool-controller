import XCTest

@MainActor
final class ServerLogsUITests: XCTestCase {
    private let timeout: TimeInterval = 10

    func testAdminBrowsesSearchesFiltersAndFollowsLogs() {
        let app = launch()
        openLogs(app)
        XCTAssertTrue(log("Pump cycle 119", in: app).waitForExistence(timeout: timeout))

        let colors = app.switches["server-logs-colors"]
        let follow = app.switches["server-logs-follow"]
        XCTAssertEqual(colors.value as? String, "0")
        XCTAssertEqual(follow.value as? String, "0")

        let level = app.staticTexts["server-log-level-120"]
        XCTAssertTrue(level.exists)
        XCTAssertEqual(level.value as? String, "Plain")
        toggle(colors)
        XCTAssertEqual(colors.value as? String, "1")
        XCTAssertEqual(level.value as? String, "Color coded")

        toggle(follow)
        XCTAssertTrue(log("New server log 121", in: app).waitForExistence(timeout: timeout))
        toggle(follow)
        XCTAssertEqual(follow.value as? String, "0")

        let older = log("Pump cycle 69", in: app)
        for _ in 0..<20 where !(older.exists && older.isHittable) {
            app.swipeUp(velocity: .fast)
        }
        XCTAssertTrue(older.exists, "scrolling back loads the next batch")

        for _ in 0..<20 where !(app.textFields["server-logs-search"].exists && app.textFields["server-logs-search"].isHittable) {
            app.swipeDown(velocity: .fast)
        }
        let search = app.textFields["server-logs-search"]
        search.tap()
        search.typeText("Heater\n")
        XCTAssertTrue(log("Heater failure 120", in: app).waitForExistence(timeout: timeout))
        XCTAssertTrue(waitForDisappearance(log("Pump cycle 119", in: app)))

        app.buttons["Clear Search"].tap()
        XCTAssertTrue(log("Pump cycle 119", in: app).waitForExistence(timeout: timeout))

        app.buttons["server-logs-levels"].tap()
        let errors = app.buttons["ERROR"]
        if errors.waitForExistence(timeout: 2) {
            errors.tap()
        } else {
            app.switches["ERROR"].tap()
        }
        // dismiss the menu by tapping outside it
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.05, dy: 0.95)).tap()
        XCTAssertTrue(waitForDisappearance(log("Pump cycle 119", in: app)))
        XCTAssertTrue(log("Heater failure 120", in: app).exists)
    }

    func testAdminChangesLogRotation() {
        let app = launch()
        openLogs(app)
        let rotation = app.navigationBars["Server Logs"].buttons["Log Rotation"]
        XCTAssertTrue(rotation.waitForExistence(timeout: timeout))
        rotation.tap()

        let size = app.textFields["server-logs-size"]
        XCTAssertTrue(size.waitForExistence(timeout: timeout))
        replace(size, with: "0")
        app.buttons["Done"].tap()
        XCTAssertTrue(app.staticTexts["Enter a size from 1 to 100 MB and 1 to 20 log files."].waitForExistence(timeout: timeout))
        XCTAssertFalse(app.buttons["Save Rotation"].exists)
        replace(size, with: "2")

        let files = app.textFields["server-logs-files"]
        replace(files, with: "3")
        app.buttons["Done"].tap()
        let confirm = app.buttons["Save"]
        XCTAssertTrue(confirm.waitForExistence(timeout: timeout))
        confirm.tap()
        XCTAssertTrue(waitForDisappearance(size))

        rotation.tap()
        XCTAssertTrue(size.waitForExistence(timeout: timeout))
        XCTAssertEqual(size.value as? String, "2")
        XCTAssertEqual(files.value as? String, "3")
    }

    func testViewerCannotOpenServerLogs() {
        assertHidden("-uiTestViewer")
    }

    func testOperatorCannotOpenServerLogs() {
        assertHidden("-uiTestOperator")
    }

    private func assertHidden(_ argument: String) {
        let app = launch([argument])
        XCTAssertTrue(app.buttons["Event Log"].waitForExistence(timeout: timeout))
        XCTAssertFalse(app.buttons["Maintenance"].exists)
        XCTAssertFalse(app.buttons["Server Logs"].exists)
    }

    private func launch(_ extra: [String] = []) -> XCUIApplication {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchArguments = ["-uiTesting", "-uiTestReset", "-uiTestSites"] + extra
        app.launch()
        return app
    }

    private func openLogs(_ app: XCUIApplication) {
        let maintenance = app.buttons["Maintenance"]
        XCTAssertTrue(maintenance.waitForExistence(timeout: timeout))
        maintenance.tap()
        XCTAssertTrue(app.navigationBars["Server Maintenance"].waitForExistence(timeout: timeout))
        let logs = app.buttons["Server Logs"]
        for _ in 0..<8 where !(logs.exists && logs.isHittable) {
            app.swipeUp()
        }
        XCTAssertTrue(logs.exists)
        logs.tap()
        XCTAssertTrue(app.navigationBars["Server Logs"].waitForExistence(timeout: timeout))
    }

    private func toggle(_ element: XCUIElement) {
        let inner = element.switches.firstMatch
        if inner.exists {
            inner.tap()
        } else {
            element.coordinate(withNormalizedOffset: CGVector(dx: 0.93, dy: 0.5)).tap()
        }
    }

    private func replace(_ field: XCUIElement, with text: String) {
        // double-tap the right-aligned number to select it
        field.coordinate(withNormalizedOffset: CGVector(dx: 1, dy: 0.5))
            .withOffset(CGVector(dx: -5, dy: 0))
            .doubleTap()
        field.typeText(text)
        XCTAssertEqual(field.value as? String, text)
    }

    private func log(_ message: String, in app: XCUIApplication) -> XCUIElement {
        app.staticTexts.matching(NSPredicate(format: "label ENDSWITH %@", " " + message)).firstMatch
    }

    private func waitForDisappearance(_ element: XCUIElement) -> Bool {
        let predicate = NSPredicate(format: "exists == false")
        return XCTWaiter.wait(for: [XCTNSPredicateExpectation(predicate: predicate, object: element)], timeout: timeout) == .completed
    }
}
