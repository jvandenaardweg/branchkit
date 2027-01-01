# Screenshots for pull requests

Real pictures of the CLI, the website and the desktop app, that look the same on every computer. They show the shop of
[apps/www/CLAUDE.md](../../apps/www/CLAUDE.md), made anew for each picture, so nothing of yours is in them. Needs Chrome, and for
the CLI also Docker and Python 3.

```bash
pnpm screenshot cli reset "branchkit reset" "<wait [y/N]>"
pnpm screenshot web merge /docs/merge
pnpm screenshot desktop project /projects/shop
```

The first word after the kind is the name of the picture. Take pictures of the website one after another: two at once get in each
other's way. They go to `.screenshots/`, which git ignores. **Look at each one**, and then put them on GitHub with the number of the pull request:

```bash
pnpm -s screenshot put 123 .screenshots/reset-*.png
```

That prints the Markdown for the text of the pull request. The pictures are public from then on, on the branch `pr-screenshots`.
Never delete that branch: every pull request would lose its pictures.

For how it looked before your change, take the same picture of another ref, with a name of its own:

```bash
pnpm screenshot cli reset-before --ref origin/main "branchkit reset" "<wait [y/N]>"
```

## The CLI

Each line is typed in a real shell, in the terminal that VS Code has too, 100 columns wide, and the next step comes when it is
done. You get the last screen in a dark and a light theme. A step can also be:

- `<wait text>`: go on when this text appears, instead of when the command is done. For a question, which waits for an answer.
- `<up>`, `<down>`, `<enter>` or `<esc>`: press that key, for a list or the view. Put a `<wait text>` after one that starts something.

```bash
pnpm screenshot cli view branchkit "<wait what you can do>" "<enter>"
```

And the options:

- `--in <branch>`: where the shell starts. `add-sale` (two prices changed) unless you say `fix-tax` (a column renamed), `new-cart`
  (nothing changed) or `main`.
- `--setup <line>`: runs there first and isn't in the picture. It can use `sql <database> "<statement>"`.
- `--rows <count>`: how high the terminal is, 40 unless you say so. Output that doesn't fit is an error, not half a picture.

## The desktop app

A screen is an address of `SCREENS` in `apps/desktop/src/renderer/src/testing/screens.ts`. As in the tests there, the main process is
made up. So the frame of the window and the tray icon aren't in the picture.

## In a cloud session

Start Docker first: `(dockerd >/tmp/dockerd.log 2>&1 &)`. `gh pr` doesn't work there. Change the text of the pull request with
`gh api -X PATCH repos/jvandenaardweg/branchkit/pulls/<number> -F body=@<file>`.
