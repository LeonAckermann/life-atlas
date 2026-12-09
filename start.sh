#!/usr/bin/env bash
# Life Atlas for Linux (and macOS): run ./start.sh in a terminal. The first time it sets itself up (a few
# minutes), then it opens Life Atlas in your browser. Keep the window open while you use it; Ctrl+C stops it.
cd "$(dirname "$0")" || exit 1
export PATH="/opt/homebrew/bin:/usr/local/bin:/Library/Frameworks/Python.framework/Versions/Current/bin:$PATH"
for py in python3.14 python3.13 python3.12 python3.11 python3.10 python3 python; do
  path=$(command -v "$py" 2>/dev/null) || continue
  # macOS: /usr/bin/python3 without Apple's developer tools only offers to install them (and is too old anyway)
  if [ "$path" = /usr/bin/python3 ] && [ "$(uname)" = Darwin ] && ! xcode-select -p >/dev/null 2>&1; then continue; fi
  if "$path" -c 'import sys; sys.exit(sys.version_info < (3, 10))' 2>/dev/null; then
    exec "$path" launch.py "$@"
  fi
done
echo
echo "  Life Atlas needs Python 3.10 or newer."
if [ "$(uname)" = Darwin ]; then
  echo "  Get it from https://www.python.org/downloads/ (or: brew install python), then start Life Atlas again."
  open "https://www.python.org/downloads/macos/" 2>/dev/null
else
  echo "  Install it with your package manager, e.g.  sudo apt install python3 python3-venv  (Debian, Ubuntu)"
  echo "  or  sudo dnf install python3  (Fedora), then run ./start.sh again."
fi
echo
read -r -p "  Press Enter to close. " _
exit 1
