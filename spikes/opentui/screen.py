#!/usr/bin/env python3
"""Render a raw terminal byte stream (from pty.ts) into a text screen with pyte.

Usage: screen.py <stream-file> [cols] [rows] [--colors]
Colors: prints each row with per-cell fg/bg annotations for cells that differ
from the row's dominant style (optional, verbose).
"""
import sys

import pyte

path = sys.argv[1]
cols = int(sys.argv[2]) if len(sys.argv) > 2 else 120
rows = int(sys.argv[3]) if len(sys.argv) > 3 else 36
show_colors = "--colors" in sys.argv

screen = pyte.Screen(cols, rows)
stream = pyte.ByteStream(screen)
with open(path, "rb") as fh:
    stream.feed(fh.read())

for y in range(rows):
    line = screen.display[y].rstrip()
    print(f"{y + 1:02d}|{line}")

if show_colors:
    print("\n--- non-default cells ---")
    for y in range(rows):
        for x in range(cols):
            ch = screen.buffer[y][x]
            if ch.data != " " and (ch.fg != "default" or ch.bg != "default"):
                print(f"{y + 1:02d}:{x + 1:02d} {ch.data!r} fg={ch.fg} bg={ch.bg} bold={ch.bold}")
