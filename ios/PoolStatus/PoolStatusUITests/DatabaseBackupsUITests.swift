import XCTest

@MainActor
final class DatabaseBackupsUITests: XCTestCase {
    private let timeout: TimeInterval = 10

    func testAdminCreatesBackupAndRestoresFromServer() {
        let app = launch()
        openBackups(app)

        let backup = app.buttons["database-backup-now"]
        XCTAssertTrue(backup.waitForExistence(timeout: timeout))
        backup.tap()
        XCTAssertTrue(app.staticTexts["Backup created."].waitForExistence(timeout: timeout))

        let restore = app.buttons["database-restore-now"]
        reveal(restore, in: app)
        restore.tap()
        let buttons = app.buttons.matching(NSPredicate(format: "label == 'Restore Now' AND identifier != 'database-restore-now'"))
        XCTAssertTrue(buttons.firstMatch.waitForExistence(timeout: timeout))
        buttons.firstMatch.tap()
        XCTAssertTrue(app.staticTexts["Database restored."].waitForExistence(timeout: timeout))
    }

    func testAdminRestoresFileFromDevice() {
        let app = launch(["-uiTestBackupFile"])
        openBackups(app)

        let source = app.buttons["database-restore-source"]
        XCTAssertTrue(source.waitForExistence(timeout: timeout))
        reveal(source, in: app)
        source.tap()
        let local = app.buttons["On This Device"]
        XCTAssertTrue(local.waitForExistence(timeout: timeout))
        local.tap()

        let file = app.buttons["database-restore-file"]
        XCTAssertTrue(file.waitForExistence(timeout: timeout))
        let restore = app.buttons["database-restore-now"]
        XCTAssertFalse(restore.isEnabled)
        file.tap()
        XCTAssertTrue(app.buttons["ui-test-backup.ndjson.gz"].waitForExistence(timeout: timeout))
        reveal(restore, in: app)
        restore.tap()
        let buttons = app.buttons.matching(NSPredicate(format: "label == 'Restore Now' AND identifier != 'database-restore-now'"))
        XCTAssertTrue(buttons.firstMatch.waitForExistence(timeout: timeout))
        buttons.firstMatch.tap()
        XCTAssertTrue(app.staticTexts["Database restored."].waitForExistence(timeout: timeout))
    }

    func testAdminChangesScheduleAndRetention() {
        let app = launch()
        openBackups(app)

        let scheduled = app.switches["database-backup-scheduled"]
        reveal(scheduled, in: app)
        XCTAssertEqual(scheduled.value as? String, "1")
        let inner = scheduled.switches.firstMatch
        if inner.exists {
            inner.tap()
        } else {
            scheduled.coordinate(withNormalizedOffset: CGVector(dx: 0.93, dy: 0.5)).tap()
        }
        XCTAssertEqual(scheduled.value as? String, "0")

        let keep = app.textFields["database-backup-keep"]
        reveal(keep, in: app)
        XCTAssertEqual(keep.value as? String, "14")
        keep.coordinate(withNormalizedOffset: CGVector(dx: 1, dy: 0.5))
            .withOffset(CGVector(dx: -5, dy: 0))
            .doubleTap()
        keep.typeText("1")
        XCTAssertEqual(keep.value as? String, "1")
        if app.buttons["Done"].exists {
            app.buttons["Done"].tap()
        }

        let save = app.buttons["database-backup-save"]
        reveal(save, in: app)
        save.tap()
        let confirm = app.buttons["Save"]
        XCTAssertTrue(confirm.waitForExistence(timeout: timeout))
        confirm.tap()
        XCTAssertTrue(app.staticTexts["Backup settings saved."].waitForExistence(timeout: timeout))
    }

    func testViewerCannotOpenDatabaseBackups() {
        assertHidden("-uiTestViewer")
    }

    func testOperatorCannotOpenDatabaseBackups() {
        assertHidden("-uiTestOperator")
    }

    private func assertHidden(_ argument: String) {
        let app = launch([argument])
        XCTAssertTrue(app.buttons["Event Log"].waitForExistence(timeout: timeout))
        XCTAssertFalse(app.buttons["Maintenance"].exists)
        XCTAssertFalse(app.buttons["Database Backups"].exists)
    }

    private func launch(_ extra: [String] = []) -> XCUIApplication {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchArguments = ["-uiTesting", "-uiTestReset", "-uiTestSites"] + extra
        app.launch()
        return app
    }

    private func openBackups(_ app: XCUIApplication) {
        let maintenance = app.buttons["Maintenance"]
        XCTAssertTrue(maintenance.waitForExistence(timeout: timeout))
        maintenance.tap()
        XCTAssertTrue(app.navigationBars["Server Maintenance"].waitForExistence(timeout: timeout))
        let backups = app.buttons["Database Backups"]
        reveal(backups, in: app)
        XCTAssertTrue(backups.exists)
        backups.tap()
        XCTAssertTrue(app.navigationBars["Database Backups"].waitForExistence(timeout: timeout))
    }

    private func reveal(_ element: XCUIElement, in app: XCUIApplication) {
        _ = element.waitForExistence(timeout: 2)
        for _ in 0..<8 where !(element.exists && element.isHittable) {
            app.swipeUp()
        }
    }
}
