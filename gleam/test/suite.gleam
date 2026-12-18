import activity_test
import cache_alert_test
import codex_models_test
import context_handoff_test
import deepseek_test
import footer_state_test
import footer_test
import footer_values_test
import messenger_test
import session_commands_test

pub fn main() {
  activity_test.main()
  cache_alert_test.main()
  codex_models_test.main()
  context_handoff_test.main()
  deepseek_test.main()
  footer_state_test.run()
  footer_test.main()
  footer_values_test.run()
  messenger_test.main()
  session_commands_test.main()
}
