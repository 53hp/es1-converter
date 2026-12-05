#!/bin/bash
# Double-click to start the ES-1 Converter and open it in Chrome.
# Keep this window open while you use the app; close it (or press Ctrl+C) to stop.

PORT=5133
URL="http://localhost:$PORT"
cd "$(dirname "$0")" || exit 1

open_browser() {
  if open -Ra "Google Chrome" 2>/dev/null; then open -a "Google Chrome" "$URL"
  elif open -Ra "Microsoft Edge" 2>/dev/null; then open -a "Microsoft Edge" "$URL"
  else
    echo "Chrome isn't installed. MIDI sending needs Chrome or Edge; opening your default browser anyway."
    open "$URL"
  fi
}

# Already running (another window, or Claude started it)? Just open the page.
if curl -s -o /dev/null "$URL/index.html"; then
  echo "ES-1 Converter is already running at $URL"
  open_browser
  sleep 2
  exit 0
fi

if ! command -v python3 >/dev/null; then
  echo "python3 was not found. Install Apple's command line tools by running:  xcode-select --install"
  read -n 1 -s -r -p "Press any key to close."
  exit 1
fi

echo "Starting ES-1 Converter at $URL"
echo "Leave this window open while you use the app. Close it to stop."
python3 -m http.server "$PORT" --bind 127.0.0.1 >/dev/null 2>&1 &
SERVER=$!
trap 'kill $SERVER 2>/dev/null' EXIT INT TERM HUP

# Wait for the server to answer, then open the browser.
for _ in $(seq 1 50); do
  curl -s -o /dev/null "$URL/index.html" && break
  sleep 0.1
done
if ! kill -0 $SERVER 2>/dev/null; then
  echo "The server didn't start. Is something else using port $PORT?"
  read -n 1 -s -r -p "Press any key to close."
  exit 1
fi
open_browser
wait $SERVER
