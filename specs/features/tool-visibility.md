# Tool visibility

## Overview

Alt+O and `/toggle-tools` hide or restore the text of agent tool calls in the interactive conversation.

## Behavior

WHEN an interactive session starts, THE transcript SHALL show agent tool calls.

WHEN the user runs `/toggle-tools`, THE transcript SHALL switch the visibility of agent tool text.

WHEN the user presses Alt+O, THE transcript SHALL switch the visibility of agent tool text.

THE toggle SHALL leave Pi's Ctrl+O expansion shortcut unchanged.

WHILE tool text is hidden, THE transcript SHALL omit text-only tool rows without reserving space for them.

WHEN tool text is restored, THE transcript SHALL use the original tool renderers at the current expansion level.

THE toggle SHALL leave manual shell entries visible.

THE toggle SHALL leave inline images visible.

THE toggle SHALL leave saved messages unchanged.

THE toggle SHALL leave model context unchanged.

THE toggle SHALL leave transcript exports unchanged.
