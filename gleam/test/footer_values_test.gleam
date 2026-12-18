import footer_values as v

pub fn run() {
  bars()
  amounts()
  models()
  assert v.parse_plan_progress("- [x] A\n  - [X] B\n- [ ] C\ntext - [x]")
    == #(2, 3)
  assert v.parse_plan_progress("no tasks") == #(0, 0)
  assert v.display_path("projects", "agent-config")
    == ".../projects/agent-config"
  assert v.format_duration(1.0, 2000.0) == "0m"
  assert v.format_duration(61.0, 1000.0) == "1m"
  assert v.format_duration(3600.0, 0.0) == "1h"
  assert v.format_duration(3600.1, 0.0) == "1h 1m"
  assert v.format_duration(86_400.0, 0.0) == "1d"
  assert v.format_duration(90_120.0, 0.0) == "1d 1h"
}

fn bars() {
  assert v.progress_bar(v.Unknown, v.progress_width) == "──────────"
  assert v.progress_bar(v.Percent(-1.0), 3) == "───"
  assert v.progress_bar(v.Percent(0.0), 10) == "──────────"
  assert v.progress_bar(v.Percent(4.0), 10) == "━─────────"
  assert v.progress_bar(v.Percent(100.0), 10) == "━━━━━━━━━━"
  assert v.progress_bar(v.Percent(45.0), 10) == "━━━━━─────"
  assert v.progress_bar(v.Percent(110.0), 3) == "━━━"
  let fg = fn(color, text) { color <> ":" <> text }
  let tiny = v.Percent(4.0)
  assert v.colored_bar(fg, tiny, v.usage_bar_color(tiny))
    == "error:━dim:─────────"
  assert v.colored_bar(fg, v.Unknown, "accent") == "accent:dim:──────────"
  assert v.usage_bar_color(v.Unknown) == "dim"
  assert v.usage_bar_color(v.Percent(20.0)) == "warning"
  assert v.usage_bar_color(v.Percent(40.0)) == "warning"
  assert v.usage_bar_color(v.Percent(40.1)) == "success"
  assert v.context_bar_color("") == "dim"
  assert v.context_bar_color("normal") == "success"
  assert v.context_bar_color("warning") == "warning"
  assert v.context_bar_color("stop") == "error"
  assert v.format_percent(v.Unknown) == "--"
  assert v.format_percent(v.Percent(-1.0)) == "0%"
  assert v.format_percent(v.Percent(12.5)) == "13%"
  assert v.format_percent(v.Percent(101.0)) == "100%"
}

fn amounts() {
  assert v.format_tokens(999) == "999"
  assert v.format_tokens(1500) == "2k"
  assert v.format_tokens(999_499) == "999k"
  assert v.format_tokens(999_500) == "1.0m"
  assert v.format_tokens(1_234_567) == "1.2m"
  assert v.format_money(0.0) == "$0"
  assert v.format_money(0.0042) == "$0.0042"
  assert v.format_money(0.0000288) == "$0.000029"
  assert v.format_money(1.5) == "$1.50"
  assert v.currency_prefix("USD") == "$"
  assert v.currency_prefix("EUR") == "€"
  assert v.currency_prefix("CNY") == "¥"
  assert v.currency_prefix("GBP") == "GBP "
}

fn models() {
  assert v.model_name_parts("claude-opus-5", True)
    == #("claude-", "opus", "-5", "warning")
  assert v.model_name_parts("opus-5", False) == #("opus-5", "", "", "purple")
  assert v.model_name_parts("deepseek-flash", False)
    == #("", "flash", "", "accent")
  assert v.model_name_parts("deepseek-v4-pro", False)
    == #("", "v4-pro", "", "warning")
  assert v.model_name_parts("deepseek-vision-pro", False)
    == #("", "vision-pro", "", "purple")
  assert v.model_name_parts("gpt-5.6-terra", False)
    == #("gpt-5.6-", "terra", "", "accent")
  assert v.model_name_parts("gpt-6-luna", False).3 == "accent"
  assert v.model_name_parts("gpt-6-sol", False).3 == "warning"
  assert v.model_name_parts("gpt-6-astra", False).3 == "error"
  assert v.model_name_parts("gpt-6-terra-extra", False).3 == "purple"
}
