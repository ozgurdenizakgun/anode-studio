#!/bin/bash
# Serves the app on this computer only (127.0.0.1) and opens it in the browser.
cd "$(dirname "$0")" || exit 1
exec /usr/bin/perl tools/serve.pl "$PWD/app"
