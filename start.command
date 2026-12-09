#!/bin/bash
# Life Atlas for macOS: double-click this file. The first time it sets itself up (a few minutes), then it
# opens Life Atlas in your browser. Keep the Terminal window open while you use it; close it to stop.
# (If macOS says it can't check this file: right-click it, choose Open, then Open again. Once is enough.)
cd "$(dirname "$0")" || exit 1
exec /bin/bash ./start.sh "$@"
