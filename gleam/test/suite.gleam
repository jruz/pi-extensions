import activity_test
import agent_hooks_test
import background_lifecycle_test
import background_registry_test
import cache_alert_test
import chat_preview_test
import claude_test
import codex_account_swap_test
import codex_models_test
import context_handoff_test
import deepseek_test
import footer_state_test
import footer_test
import footer_values_test
import messenger_test
import session_commands_test
import shared_test
import subagents_test
import tool_visibility_test
import woodpecker_test

pub fn main() {
  activity_test.main()
  agent_hooks_test.main()
  background_lifecycle_test.main()
  background_registry_test.main()
  cache_alert_test.main()
  chat_preview_test.main()
  claude_test.main()
  codex_account_swap_test.main()
  codex_models_test.main()
  context_handoff_test.main()
  deepseek_test.main()
  footer_state_test.run()
  footer_test.main()
  footer_values_test.run()
  messenger_test.main()
  session_commands_test.main()
  shared_test.main()
  subagents_test.main()
  tool_visibility_test.main()
  woodpecker_test.main()
}
