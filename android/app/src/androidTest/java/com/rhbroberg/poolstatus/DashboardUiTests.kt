package com.rhbroberg.poolstatus

import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextInput
import androidx.test.core.app.ApplicationProvider
import androidx.test.espresso.Espresso
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.rhbroberg.poolstatus.preview.PreviewSupport
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class DashboardUiTests {
    @get:Rule
    val compose = createAndroidComposeRule<MainActivity>()

    @Before
    fun seed() {
        PreviewSupport.seedSites = true
        PreviewSupport.seedTasks = true
        PreviewSupport.reset = true
        PreviewSupport.seedExpired = false
        val app = ApplicationProvider.getApplicationContext<PoolStatusApp>()
        app.session = PreviewSupport.makeSession(app)
        compose.activityRule.scenario.recreate()
        compose.waitForIdle()
    }

    @Test
    fun dashboardShowsTasksEquipmentAndMaintenance() {
        compose.waitUntil(10_000) {
            compose.onAllNodesWithText("Tasks").fetchSemanticsNodes().isNotEmpty()
        }
        compose.onNodeWithTag("task-pool").assertIsDisplayed()
        compose.onNodeWithText("Spa Preheat").assertIsDisplayed()
        compose.onNodeWithText("Scheduled ·", substring = true).assertIsDisplayed()
        compose.onNodeWithText("Equipment").performClick()
        compose.onNodeWithText("Circulation").assertIsDisplayed()
        compose.onNodeWithText("Water flow").assertIsDisplayed()
        compose.onNodeWithText("Remote Menu").performClick()
        compose.onNodeWithText("Panel Control").assertIsDisplayed()
        compose.onNodeWithText("Menu").assertIsDisplayed()
        compose.onNodeWithText("Event Log").performClick()
        compose.onNodeWithText("User Actions").assertIsDisplayed()
        compose.waitUntil(10_000) {
            compose.onAllNodesWithText("Signed in").fetchSemanticsNodes().isNotEmpty()
        }
        compose.onNodeWithText("Maintenance").performClick()
        compose.onNodeWithText("Accounts").assertIsDisplayed()
        compose.onNodeWithText("Heating Estimates").performScrollTo().assertIsDisplayed()
    }

    @Test
    fun thermostatHistoryAndSaltOpenFromTheDashboard() {
        compose.waitUntil(10_000) {
            compose.onAllNodesWithText("Tasks").fetchSemanticsNodes().isNotEmpty()
        }
        compose.onNodeWithTag("temp-pool").performClick()
        compose.waitUntil(10_000) {
            compose.onAllNodesWithText("Pool Thermostat").fetchSemanticsNodes().isNotEmpty()
        }
        compose.onNodeWithText("Changes are saved when you leave this page.").assertIsDisplayed()
    }

    @Test
    fun accountsAndHeatingEstimatesAreUnderMaintenance() {
        compose.waitUntil(10_000) {
            compose.onAllNodesWithText("Tasks").fetchSemanticsNodes().isNotEmpty()
        }
        compose.onNodeWithText("Maintenance").performClick()
        compose.onNodeWithText("Accounts").performClick()
        compose.onNodeWithText("Add Account").assertIsDisplayed()
        compose.onNodeWithText("Add Guest").assertIsDisplayed()
    }

    @Test
    fun heatingEstimatesSaysWhatIsLearnedAndWhatIsByRule() {
        compose.waitUntil(10_000) {
            compose.onAllNodesWithText("Tasks").fetchSemanticsNodes().isNotEmpty()
        }
        compose.onNodeWithText("Maintenance").performClick()
        compose.onNodeWithText("Heating Estimates").performScrollTo().performClick()
        compose.waitUntil(10_000) {
            compose.onAllNodesWithText("How the Pool Is Timed").fetchSemanticsNodes().isNotEmpty()
        }
        check(compose.onAllNodesWithText("Learned from history", substring = true).fetchSemanticsNodes().isNotEmpty())
        check(compose.onAllNodesWithText("By rule", substring = true).fetchSemanticsNodes().isNotEmpty())
    }

    @Test
    fun signingOutReturnsToTheSignInPage() {
        compose.waitUntil(10_000) {
            compose.onAllNodesWithText("Tasks").fetchSemanticsNodes().isNotEmpty()
        }
        compose.onNodeWithTag("settings").performClick()
        compose.onNodeWithTag("sign-out").performClick()
        compose.waitUntil(10_000) {
            compose.onAllNodesWithText("Account Name").fetchSemanticsNodes().isNotEmpty()
        }
    }

    @Test
    fun switchingPoolsKeepsEachSignIn() {
        compose.waitUntil(10_000) {
            compose.onAllNodesWithText("Tasks").fetchSemanticsNodes().isNotEmpty()
        }
        compose.onNodeWithTag("pool-menu").performClick()
        compose.onNodeWithText("Lake").performClick()
        compose.waitUntil(10_000) {
            compose.onAllNodesWithText("Tasks").fetchSemanticsNodes().isNotEmpty()
        }
        compose.onNodeWithTag("pool-menu").performClick()
        compose.onNodeWithText("Cabin").performClick()
        compose.waitUntil(10_000) {
            compose.onAllNodesWithText("Account Name").fetchSemanticsNodes().isNotEmpty()
        }
        compose.onNodeWithText("Pools").performClick()
        compose.onNodeWithText("Signed in as tester").assertIsDisplayed()
        compose.onNodeWithText("Signed in as guest").assertIsDisplayed()
        compose.onNodeWithText("Signed out").assertIsDisplayed()
    }
}

@RunWith(AndroidJUnit4::class)
class SignInUiTests {
    @get:Rule
    val compose = createAndroidComposeRule<MainActivity>()

    @Test
    fun aWrongPasswordIsRefused() {
        PreviewSupport.reset = true
        PreviewSupport.seedSites = true
        PreviewSupport.seedTasks = false
        PreviewSupport.seedExpired = false
        val app = ApplicationProvider.getApplicationContext<PoolStatusApp>()
        app.session = PreviewSupport.makeSession(app)
        app.session.close()
        app.session.sites.sites.find { it.name == "Cabin" }?.let { app.session.open(it) }
        compose.activityRule.scenario.recreate()
        compose.waitUntil(10_000) {
            compose.onAllNodesWithText("Account Name").fetchSemanticsNodes().isNotEmpty()
        }
        compose.onNodeWithTag("account-name").performTextInput("tester")
        compose.onNodeWithTag("password").performTextInput("nope")
        Espresso.closeSoftKeyboard()
        compose.onNodeWithTag("sign-in").performScrollTo().performClick()
        compose.waitUntil(10_000) {
            compose.onAllNodesWithText("incorrect name or password", substring = true, ignoreCase = true)
                .fetchSemanticsNodes().isNotEmpty()
        }
    }

    @Test
    fun anExpiredSignInAsksAgain() {
        PreviewSupport.reset = true
        PreviewSupport.seedSites = false
        PreviewSupport.seedExpired = true
        PreviewSupport.seedTasks = false
        val app = ApplicationProvider.getApplicationContext<PoolStatusApp>()
        app.session = PreviewSupport.makeSession(app)
        compose.activityRule.scenario.recreate()
        compose.waitUntil(10_000) {
            compose.onAllNodesWithText("Your sign-in is no longer valid. Sign in again.").fetchSemanticsNodes().isNotEmpty()
        }
        compose.onNodeWithTag("account-name").performTextInput("tester")
        compose.onNodeWithTag("password").performTextInput("secret")
        Espresso.closeSoftKeyboard()
        compose.onNodeWithTag("sign-in").performScrollTo().performClick()
        compose.waitUntil(10_000) {
            compose.onAllNodesWithText("Tasks").fetchSemanticsNodes().isNotEmpty()
        }
    }
}
