"""Run a command in a terminal of its own, for the tests: `terminal.py <columns>x<rows> <command...>`.

What is written to stdin are the keys, what the terminal shows goes to stdout. It ends as the command does. Node has nothing for
this, and `script` is another program on every system.
"""

import fcntl
import os
import pty
import select
import signal
import struct
import sys
import termios

columns, rows = (int(size) for size in sys.argv[1].split("x"))
child, terminal = pty.fork()
if child == 0:
    # The size is there before the command can ask for it.
    fcntl.ioctl(0, termios.TIOCSWINSZ, struct.pack("HHHH", rows, columns, 0, 0))
    os.execvp(sys.argv[2], sys.argv[2:])

sources = [terminal, 0]
while terminal in sources:
    for source in select.select(sources, [], [])[0]:
        try:
            data = os.read(source, 65536)
        except OSError:
            # Linux says it this way when the command is gone.
            data = b""
        if not data:
            sources.remove(source)
            if source == 0:
                # Nobody is there any more: a question would wait forever.
                os.kill(child, signal.SIGHUP)
        elif source == 0:
            os.write(terminal, data)
        else:
            os.write(1, data)
code = os.waitstatus_to_exitcode(os.waitpid(child, 0)[1])
sys.exit(code if code >= 0 else 128 - code)
