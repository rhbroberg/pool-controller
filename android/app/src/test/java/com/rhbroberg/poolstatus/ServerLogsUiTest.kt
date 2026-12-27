package com.rhbroberg.poolstatus

import androidx.compose.ui.test.junit4.createComposeRule
import org.junit.Rule
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
// Robolectric never becomes idle with a text field in a dialog wider than 320dp.
@Config(sdk = [34], qualifiers = "h891dp")
class ServerLogsUiTest : ServerLogsUiScenarios() {
    @get:Rule
    override val compose = createComposeRule()
}
