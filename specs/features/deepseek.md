# DeepSeek

## Overview

The extension registers DeepSeek chat models and provides account and model management in Pi.

## Authentication

THE extension SHALL resolve API credentials through Pi's active model registry.

THE extension SHALL delegate credential changes to Pi's `/login` and `/logout` commands.

THE extension SHALL store its base URL override in the active Pi profile.

## Model discovery

THE extension SHALL register its known models before making network requests.

WHEN the first session starts, THE extension SHALL attempt model discovery without blocking the session.

IF discovery fails, THEN THE extension SHALL leave the current catalog registered.

WHEN the user requests a model refresh, THE extension SHALL report the outcome.
