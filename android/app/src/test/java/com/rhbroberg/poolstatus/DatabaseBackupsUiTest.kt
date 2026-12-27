package com.rhbroberg.poolstatus

import androidx.compose.ui.test.junit4.createComposeRule
import org.junit.Rule
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "h891dp")
class DatabaseBackupsUiTest : DatabaseBackupsUiScenarios() {
    @get:Rule
    override val compose = createComposeRule()
}
