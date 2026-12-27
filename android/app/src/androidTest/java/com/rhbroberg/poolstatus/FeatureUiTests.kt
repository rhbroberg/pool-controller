package com.rhbroberg.poolstatus

import androidx.compose.ui.test.assertCountEquals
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
class FeatureUiTests {
    @get:Rule
    val compose = createAndroidComposeRule<MainActivity>()

    @Before
    fun reset() {
        PreviewSupport.reset = true
        PreviewSupport.seedSites = false
        PreviewSupport.seedTasks = false
        PreviewSupport.seedExpired = false
        val app = ApplicationProvider.getApplicationContext<PoolStatusApp>()
        app.session = PreviewSupport.makeSession(app)
        compose.activityRule.scenario.recreate()
        compose.waitForIdle()
    }

    @Test
    fun firstLaunchAddsAPoolAndSignsIn() {
        compose.onNodeWithText("No Pools Yet").assertIsDisplayed()
        compose.onNodeWithTag("add-site").performClick()
        compose.onNodeWithTag("site-name").performTextInput("Home")
        compose.onNodeWithTag("site-address").performTextInput("home.test:3000")
        Espresso.closeSoftKeyboard()
        compose.onNodeWithTag("connect").performClick()
        compose.waitUntil(10_000) {
            compose.onAllNodesWithText("Account Name").fetchSemanticsNodes().isNotEmpty()
        }
        compose.onNodeWithTag("account-name").performTextInput("tester")
        compose.onNodeWithTag("password").performTextInput("secret")
        Espresso.closeSoftKeyboard()
        compose.onNodeWithTag("sign-in").performScrollTo().performClick()
        compose.waitUntil(10_000) {
            compose.onAllNodesWithText("Tasks").fetchSemanticsNodes().isNotEmpty()
        }
        compose.onNodeWithTag("task-pool").assertIsDisplayed()
        compose.onNodeWithText("Spa Preheat").assertIsDisplayed()
        compose.onNodeWithText("Equipment").assertIsDisplayed()
    }

    @Test
    fun unreachableServerIsNotAdded() {
        compose.onNodeWithTag("add-site").performClick()
        compose.onNodeWithTag("site-address").performTextInput("offline.test:3000")
        Espresso.closeSoftKeyboard()
        compose.onNodeWithTag("connect").performClick()
        compose.waitUntil(10_000) {
            compose.onAllNodesWithText("Couldn’t reach", substring = true).fetchSemanticsNodes().isNotEmpty()
                || compose.onAllNodesWithText("failed to connect", substring = true).fetchSemanticsNodes().isNotEmpty()
        }
        compose.onAllNodesWithText("Account Name").assertCountEquals(0)
    }

    @Test
    fun guestLinkAddsAPoolAndAsksForAPassword() {
        compose.onNodeWithTag("add-site").performClick()
        compose.onNodeWithTag("guest-link").performScrollTo().performTextInput(
            "http://home.test:3000/join?name=sunny-otter&code=preview-guest-code"
        )
        Espresso.closeSoftKeyboard()
        compose.onNodeWithText("Open Guest Link").performScrollTo().performClick()
        compose.waitUntil(10_000) {
            compose.onAllNodesWithText("Choose a Password").fetchSemanticsNodes().isNotEmpty()
                || compose.onAllNodesWithText("Signed in as sunny-otter").fetchSemanticsNodes().isNotEmpty()
        }
    }
}
