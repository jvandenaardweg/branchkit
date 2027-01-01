# Changelog

## [0.16.0](https://github.com/jvandenaardweg/branchkit/compare/v0.15.0...v0.16.0) (2027-01-01)


### Features

* **cli:** say when a command is stopped, and show what it left ([#330](https://github.com/jvandenaardweg/branchkit/issues/330)) ([37608f9](https://github.com/jvandenaardweg/branchkit/commit/37608f9e18f17bf8f6d3cf9111a5bb195e4fa886))
* **cli:** show progress every ten seconds where there is no terminal ([#329](https://github.com/jvandenaardweg/branchkit/issues/329)) ([ed5d923](https://github.com/jvandenaardweg/branchkit/commit/ed5d923fcf1af4378cf34febb5817073c16ad587))


### Bug Fixes

* **cli:** end merge with exit code 1 when rows stay in the branch ([#328](https://github.com/jvandenaardweg/branchkit/issues/328)) ([6097485](https://github.com/jvandenaardweg/branchkit/commit/6097485582e49ae2854cba4a291f2fc8ee439653))
* **cli:** have merge warn of what it leaves as it is ([#324](https://github.com/jvandenaardweg/branchkit/issues/324)) ([b7c03c4](https://github.com/jvandenaardweg/branchkit/commit/b7c03c4547f8f80430b58d3aebb504cbc04dbf2e))
* **cli:** have reset say how old the copied data is ([#321](https://github.com/jvandenaardweg/branchkit/issues/321)) ([d2c8694](https://github.com/jvandenaardweg/branchkit/commit/d2c86946d349cd3e2446d70934e14beae1b30681))
* **cli:** name materialized views and large objects that diff skips ([#322](https://github.com/jvandenaardweg/branchkit/issues/322)) ([3571b80](https://github.com/jvandenaardweg/branchkit/commit/3571b80ba7ef5bf2a8e36525df8dc729fdc11ac5))

## [0.15.0](https://github.com/jvandenaardweg/branchkit/compare/v0.14.0...v0.15.0) (2027-01-01)


### Features

* **cli:** find the dev database in more variables at init ([#315](https://github.com/jvandenaardweg/branchkit/issues/315)) ([acc2705](https://github.com/jvandenaardweg/branchkit/commit/acc270503bee1d022ddef3a44c3706865291831d))
* **cli:** name the setting for a container that new leaves alone ([#318](https://github.com/jvandenaardweg/branchkit/issues/318)) ([b369782](https://github.com/jvandenaardweg/branchkit/commit/b369782cd83d6227b3b0e415b8d6b30eeae5f18b))
* **cli:** understand a connection string of keywords in env files ([#317](https://github.com/jvandenaardweg/branchkit/issues/317)) ([9253124](https://github.com/jvandenaardweg/branchkit/commit/9253124a6a91e19227af94ef8ea1cde1fe7036ae))


### Bug Fixes

* **cli:** copy the host and login to a new worktree's env file ([#316](https://github.com/jvandenaardweg/branchkit/issues/316)) ([a2be118](https://github.com/jvandenaardweg/branchkit/commit/a2be118b20f40880030e35d21c56550f36451ed0))
* **cli:** have init --yes keep the env file out of git ([#314](https://github.com/jvandenaardweg/branchkit/issues/314)) ([a89db3f](https://github.com/jvandenaardweg/branchkit/commit/a89db3f5bb5655cb2004fa8854110b7120d92684))

## [0.14.0](https://github.com/jvandenaardweg/branchkit/compare/v0.13.0...v0.14.0) (2026-12-31)


### Features

* **cli:** ask before reset replaces a database that another clone uses ([#308](https://github.com/jvandenaardweg/branchkit/issues/308)) ([85a2d13](https://github.com/jvandenaardweg/branchkit/commit/85a2d13782ba811c9cd702e81d5babac905002d4))
* **cli:** ask before rm drops a database that another clone uses ([#306](https://github.com/jvandenaardweg/branchkit/issues/306)) ([f68b5ee](https://github.com/jvandenaardweg/branchkit/commit/f68b5ee3f49915c06b75ffb8004872409cafb35e))
* **cli:** give results and errors a color ([#312](https://github.com/jvandenaardweg/branchkit/issues/312)) ([3fd3418](https://github.com/jvandenaardweg/branchkit/commit/3fd34183b56677c7d0b20925767e3816bc2f8699))
* **cli:** point the note for agents to `branchkit skill` ([#305](https://github.com/jvandenaardweg/branchkit/issues/305)) ([4527658](https://github.com/jvandenaardweg/branchkit/commit/45276588bbacc8b366f2302bdfeb1c306109fdd1))


### Bug Fixes

* **cli:** give more errors in --json a code of their own ([#302](https://github.com/jvandenaardweg/branchkit/issues/302)) ([17204f3](https://github.com/jvandenaardweg/branchkit/commit/17204f3bdad8afa360a50c858c5c59b41f1edf95))
* **cli:** keep a renamed branch on its own database ([#304](https://github.com/jvandenaardweg/branchkit/issues/304)) ([7cc9940](https://github.com/jvandenaardweg/branchkit/commit/7cc9940cf30c1eb6ff33dea1e04061debe592e00))
* **cli:** never give a branch the database of another clone's branch ([#307](https://github.com/jvandenaardweg/branchkit/issues/307)) ([1f10a35](https://github.com/jvandenaardweg/branchkit/commit/1f10a354fb47c38f4c7e383869eaa75ae0ca063e))
* **core:** read a database the same whatever settings its server has ([#295](https://github.com/jvandenaardweg/branchkit/issues/295)) ([edf2788](https://github.com/jvandenaardweg/branchkit/commit/edf2788ab2883947d04f64ec5231183e6cfe9b9d))

## [0.13.0](https://github.com/jvandenaardweg/branchkit/compare/v0.12.0...v0.13.0) (2026-12-31)


### Features

* **cli:** add an uninstall command ([#291](https://github.com/jvandenaardweg/branchkit/issues/291)) ([33b45bf](https://github.com/jvandenaardweg/branchkit/commit/33b45bf1231b62254e2a8d8e4ca790f97be4dece))
* **cli:** list every command in the help, with shorter pages ([#294](https://github.com/jvandenaardweg/branchkit/issues/294)) ([36855fa](https://github.com/jvandenaardweg/branchkit/commit/36855fadf2eb266348c573588bc84d3edbfc7e06))
* **cli:** make every question look the same ([33b45bf](https://github.com/jvandenaardweg/branchkit/commit/33b45bf1231b62254e2a8d8e4ca790f97be4dece))
* **cli:** undo with one command, and name branches the same way ([#292](https://github.com/jvandenaardweg/branchkit/issues/292)) ([b12992f](https://github.com/jvandenaardweg/branchkit/commit/b12992fed99997e62d9119730d4e2af08a70a8bb))

## [0.12.0](https://github.com/jvandenaardweg/branchkit/compare/v0.11.4...v0.12.0) (2026-12-30)


### Features

* **cli:** make the agent skill shorter and clearer ([#282](https://github.com/jvandenaardweg/branchkit/issues/282)) ([0bce92b](https://github.com/jvandenaardweg/branchkit/commit/0bce92b03885642f4123b3003a7892c5b2eb0df7))
* **cli:** say which rows are lost before a database is dropped or replaced ([#281](https://github.com/jvandenaardweg/branchkit/issues/281)) ([5605c2c](https://github.com/jvandenaardweg/branchkit/commit/5605c2cffe7f0bafc995a7bbcdc6a04e507a588d))


### Bug Fixes

* **cli:** say in the agent skill what Branchkit is and where it is from ([#279](https://github.com/jvandenaardweg/branchkit/issues/279)) ([b818885](https://github.com/jvandenaardweg/branchkit/commit/b8188857f61ac4e3f20e5cbcc0e883ab62d74d73))

## [0.11.4](https://github.com/jvandenaardweg/branchkit/compare/v0.11.3...v0.11.4) (2026-12-30)


### Bug Fixes

* **cli:** don't point to a merge that refuses in diff ([#273](https://github.com/jvandenaardweg/branchkit/issues/273)) ([9da1da8](https://github.com/jvandenaardweg/branchkit/commit/9da1da8f036b1b08dff8ef30ab1104e7ba1f0b9d))

## [0.11.3](https://github.com/jvandenaardweg/branchkit/compare/v0.11.2...v0.11.3) (2026-12-30)


### Bug Fixes

* **cli:** `branchkit merge`, `branchkit sync` and `branchkit diff` now check the migrations of every folder when your project has several, such as Prisma beside Drizzle or two packages with Prisma. Before, a migration of another folder that ran on only one of the two databases went unnoticed, and its rows could end up in a database twice. When one is missing, `merge` names it and the command to run ([#270](https://github.com/jvandenaardweg/branchkit/issues/270)) ([491192b](https://github.com/jvandenaardweg/branchkit/commit/491192bd8e554bf3460dbf19d467c9d91661a13c))

## [0.11.2](https://github.com/jvandenaardweg/branchkit/compare/v0.11.1...v0.11.2) (2026-12-29)


### Bug Fixes

* **cli:** `branchkit merge` and `branchkit sync` no longer copy Drizzle's migrations table when your project gave it another name or schema. That made Drizzle skip a migration. `promote`, `status`, `ls` and `diff` now read that table too. With shared ids on, a branch from an older version needs one `branchkit reset`. Merge its rows first, because a reset drops them ([#267](https://github.com/jvandenaardweg/branchkit/issues/267)) ([d499554](https://github.com/jvandenaardweg/branchkit/commit/d499554f1bce0dd07d092cb429b660aa3032fed0))

## [0.11.1](https://github.com/jvandenaardweg/branchkit/compare/v0.11.0...v0.11.1) (2026-12-29)


### Bug Fixes

* **cli:** `branchkit new` and `branchkit use-base` now warn that Rails runs your tests on `DATABASE_URL`, where they replace the rows, and show the line for `config/database.yml` that prevents it ([#266](https://github.com/jvandenaardweg/branchkit/issues/266)) ([8dc84db](https://github.com/jvandenaardweg/branchkit/commit/8dc84dbb9b6ee9ed0c6e410baa23975f8b90bda7))

## [0.11.0](https://github.com/jvandenaardweg/branchkit/compare/v0.10.0...v0.11.0) (2026-12-29)


### Features

* **cli:** show what changed with headings and colors on a terminal, in `branchkit changelog` and `branchkit update`. In the interactive view you can scroll through it ([#256](https://github.com/jvandenaardweg/branchkit/issues/256)) ([5f4db83](https://github.com/jvandenaardweg/branchkit/commit/5f4db83918bb4513547960b8441c25ac3fdd19a6))
* **cli:** support Drizzle Kit 1.0 beside the versions before it, also while a project moves from one to the other. Tested with 1.0.0-rc.6, as 1.0 itself is not out yet ([#259](https://github.com/jvandenaardweg/branchkit/issues/259)) ([777efdc](https://github.com/jvandenaardweg/branchkit/commit/777efdcf6caf1a2800d86fa74c8613777a55d33c))


### Bug Fixes

* **cli:** `merge`, `sync` and `promote` refuse when Drizzle ran a migration on only one of the two databases and Branchkit found no migrations in the project. Before, `promote` only warned ([#259](https://github.com/jvandenaardweg/branchkit/issues/259)) ([777efdc](https://github.com/jvandenaardweg/branchkit/commit/777efdcf6caf1a2800d86fa74c8613777a55d33c))

## [0.10.0](https://github.com/jvandenaardweg/branchkit/compare/v0.9.0...v0.10.0) (2026-12-29)


### Features

* **cli:** `branchkit run` warns when the branch has no database of its own, and still runs the command on the base. In the folder you cloned, `use-base` now remembers its choice for the branch, which turns the warning off ([#251](https://github.com/jvandenaardweg/branchkit/issues/251)) ([74d272c](https://github.com/jvandenaardweg/branchkit/commit/74d272cdb405e6f49ee353560d5879c8e02937d8))


### Bug Fixes

* **cli:** let `gh skill` of GitHub find the agent skill ([#223](https://github.com/jvandenaardweg/branchkit/issues/223)) ([65824ff](https://github.com/jvandenaardweg/branchkit/commit/65824ffa5d1b94ab34c2e0ca802aa562dd3b7cb9))
* **cli:** say "Branchkit" instead of "the program" in messages ([#235](https://github.com/jvandenaardweg/branchkit/issues/235)) ([ef37f22](https://github.com/jvandenaardweg/branchkit/commit/ef37f22afbf96f13437afbe898a73b2f2bd4900b))

## [0.9.0](https://github.com/jvandenaardweg/branchkit/compare/v0.8.1...v0.9.0) (2026-12-28)


### Features

* **cli:** say when the base misses a migration ([#210](https://github.com/jvandenaardweg/branchkit/issues/210)) ([00b89fa](https://github.com/jvandenaardweg/branchkit/commit/00b89fa320368a6c3665ccdf8fabc2c2d8c3c0a3))
* **cli:** shorten the question of a merge and name the next step ([#211](https://github.com/jvandenaardweg/branchkit/issues/211)) ([82a8e2c](https://github.com/jvandenaardweg/branchkit/commit/82a8e2c945288ebce028e16531e3981464f59377))
* **cli:** show what each branch is about ([#207](https://github.com/jvandenaardweg/branchkit/issues/207)) ([ff57f80](https://github.com/jvandenaardweg/branchkit/commit/ff57f80ad55f1f4ebe71f5c45d36eab1bb047651))

## [0.8.1](https://github.com/jvandenaardweg/branchkit/compare/v0.8.0...v0.8.1) (2026-12-27)


### Bug Fixes

* **cli:** use the new command names in the agent skill ([#186](https://github.com/jvandenaardweg/branchkit/issues/186)) ([9f664ed](https://github.com/jvandenaardweg/branchkit/commit/9f664ed425c92ac9ef0f8cbdd102a87ad67d82ff))
* **cli:** warn that a branch also copies waiting jobs ([#183](https://github.com/jvandenaardweg/branchkit/issues/183)) ([006e1f3](https://github.com/jvandenaardweg/branchkit/commit/006e1f309fe94ac7446b14360a5ce83c12f1cd01))
* **core:** give long branch names that start the same their own database ([#184](https://github.com/jvandenaardweg/branchkit/issues/184)) ([9d1aa51](https://github.com/jvandenaardweg/branchkit/commit/9d1aa5172398c8346107ee8ea862a44ac728435f))

## [0.8.0](https://github.com/jvandenaardweg/branchkit/compare/v0.7.0...v0.8.0) (2026-12-27)


### ⚠ BREAKING CHANGES

* **cli:** `merge --undo` on a branch takes back what was done last with that branch, which can now be its merge into the base. It says which one before it asks.
* **cli:** `branchkit ls --json` prints what `branchkit tree --json` does. The branch databases are the `databases` with the `role` `branch`, and their checkpoints those with the `role` `checkpoint` that have its name as `from`.
* **cli:** `merge --skip` counts for that merge only, and `branchkit config --forget` is gone. Put tables that no merge may touch in `branchkit.json`, as `"merge": {"skip": ["audit"]}`. What an earlier version remembered still counts, and each merge says so.
* **cli:** the letter keys that did something with a row of the interactive view are gone, and so is the row of the snapshot. Press `enter` on a row and choose from the list.

### Features

* **cli:** bring what changed in the base into a branch with `sync` ([c9fc215](https://github.com/jvandenaardweg/branchkit/commit/c9fc215db833fdd4cc40de0894d83f700ab9a24b))
* **cli:** change settings with `config set` and `config share` ([c9fc215](https://github.com/jvandenaardweg/branchkit/commit/c9fc215db833fdd4cc40de0894d83f700ab9a24b))
* **cli:** choose what to do from a list in the interactive view ([c9fc215](https://github.com/jvandenaardweg/branchkit/commit/c9fc215db833fdd4cc40de0894d83f700ab9a24b))
* **cli:** color only the words that changed in a row ([f8d1990](https://github.com/jvandenaardweg/branchkit/commit/f8d1990aec02688271d3ff7a0b51c6a1b034f0bc))
* **cli:** find a database in the list with / ([e042b88](https://github.com/jvandenaardweg/branchkit/commit/e042b8837785e1f49ed01b332eb39c636a2199a9))
* **cli:** let `merge` always go into the base ([c9fc215](https://github.com/jvandenaardweg/branchkit/commit/c9fc215db833fdd4cc40de0894d83f700ab9a24b))
* **cli:** name a branch from any folder, as in `branchkit status add-sale` ([c9fc215](https://github.com/jvandenaardweg/branchkit/commit/c9fc215db833fdd4cc40de0894d83f700ab9a24b))
* **cli:** run other words for the same command, and `run` without `--` ([c9fc215](https://github.com/jvandenaardweg/branchkit/commit/c9fc215db833fdd4cc40de0894d83f700ab9a24b))
* **cli:** set up a project with two questions ([ca761e6](https://github.com/jvandenaardweg/branchkit/commit/ca761e6425180cea872f18863e67c4364d3062a5))
* **cli:** shorter help, and an answer to more words that are no command ([c9fc215](https://github.com/jvandenaardweg/branchkit/commit/c9fc215db833fdd4cc40de0894d83f700ab9a24b))
* **cli:** show one list with `ls` and `tree` ([c9fc215](https://github.com/jvandenaardweg/branchkit/commit/c9fc215db833fdd4cc40de0894d83f700ab9a24b))
* **cli:** undo a promote with `promote --undo` ([c9fc215](https://github.com/jvandenaardweg/branchkit/commit/c9fc215db833fdd4cc40de0894d83f700ab9a24b))


### Bug Fixes

* **cli:** find the database and its env file in more projects ([ca761e6](https://github.com/jvandenaardweg/branchkit/commit/ca761e6425180cea872f18863e67c4364d3062a5))
* **cli:** let agents go on by themselves when nobody can answer ([#175](https://github.com/jvandenaardweg/branchkit/issues/175)) ([a25f00f](https://github.com/jvandenaardweg/branchkit/commit/a25f00fd77b31f8b72c20fc74632238992567f2b))
* **cli:** show control characters in names and errors as text ([c9fc215](https://github.com/jvandenaardweg/branchkit/commit/c9fc215db833fdd4cc40de0894d83f700ab9a24b))
* **cli:** show names in the setup as plain text ([#182](https://github.com/jvandenaardweg/branchkit/issues/182)) ([c919e6e](https://github.com/jvandenaardweg/branchkit/commit/c919e6e2a47e7476441bf3a1dc94e09b95ea68d2))


### Performance Improvements

* **cli:** wait less for git, lsof and the disk in everyday commands ([#180](https://github.com/jvandenaardweg/branchkit/issues/180)) ([23361bb](https://github.com/jvandenaardweg/branchkit/commit/23361bbccbe8481d4bf1545b157b317679afbc8a))

## [0.7.0](https://github.com/jvandenaardweg/branchkit/compare/v0.6.0...v0.7.0) (2026-12-27)


### ⚠ BREAKING CHANGES

* **cli:** a `DATABASE_URL` that names no user, such as `postgres://localhost/shop`, no longer connects as `postgres`. It now connects as `$PGUSER`, or else as the user of your computer, like `psql` does. If your server only has the role `postgres`, put it in the URL (`postgres://postgres@localhost/shop`) or in `$PGUSER`. A URL that names a user works as before.


### Features

* **cli:** name the system in `branchkit -v` on a terminal, and in the issue that `branchkit feedback` fills in ([#167](https://github.com/jvandenaardweg/branchkit/issues/167)) ([c7a56bf](https://github.com/jvandenaardweg/branchkit/commit/c7a56bf42e650b869eff128f7b22908eeb8de8d4))


### Bug Fixes

* **cli:** connect as `psql` does with a URL that names no user, so that it works with a Postgres from Homebrew ([#160](https://github.com/jvandenaardweg/branchkit/issues/160)) ([825f970](https://github.com/jvandenaardweg/branchkit/commit/825f970e4fafa0d9b1f6c6c84656a2a6aa23f855))
* **cli:** check env files in nested repositories too ([d083ba5](https://github.com/jvandenaardweg/branchkit/commit/d083ba56bda2c71bca3e7822a495cedaea44eba8))
* **cli:** see that a nested repository ignores its env file ([#178](https://github.com/jvandenaardweg/branchkit/issues/178)) ([5d8c446](https://github.com/jvandenaardweg/branchkit/commit/5d8c4469a21a1bb1129d5559ca456674a39b432a))
* **cli:** never lose a new column when a merge is undone while a migration adds it ([#152](https://github.com/jvandenaardweg/branchkit/issues/152)) ([9da6705](https://github.com/jvandenaardweg/branchkit/commit/9da6705126668d590494a50b052819e1477a81b4))
* **cli:** run the migrations of a merge in the schema that `?schema=` in the URL names, with Prisma 7 ([#156](https://github.com/jvandenaardweg/branchkit/issues/156)) ([49f3bfd](https://github.com/jvandenaardweg/branchkit/commit/49f3bfd7b7b7fc3d35e3aa4540ff1d917a56720b))
* **cli:** leave out rows with a random id that a migration adds itself, and warn about them, instead of merging them twice ([#156](https://github.com/jvandenaardweg/branchkit/issues/156)) ([49f3bfd](https://github.com/jvandenaardweg/branchkit/commit/49f3bfd7b7b7fc3d35e3aa4540ff1d917a56720b))
* **cli:** merge right when a migration has to run twice, renames a column for a moment, or when rows point at a row that is gone ([#156](https://github.com/jvandenaardweg/branchkit/issues/156)) ([49f3bfd](https://github.com/jvandenaardweg/branchkit/commit/49f3bfd7b7b7fc3d35e3aa4540ff1d917a56720b))
* **cli:** refuse a promote in a repo with several migration folders also when one is deep in the repo, which can refuse a promote that worked before ([#157](https://github.com/jvandenaardweg/branchkit/issues/157)) ([b3f61df](https://github.com/jvandenaardweg/branchkit/commit/b3f61df29d6dfba7f3afd7c2f9aeb94084c481e8))
* **cli:** keep the backups of projects apart when the names of their databases are 45 characters or longer; backups made earlier for such a name stay on the server, but are no longer listed ([#153](https://github.com/jvandenaardweg/branchkit/issues/153)) ([d4af56f](https://github.com/jvandenaardweg/branchkit/commit/d4af56f4eceb8250d2164bf592f96fef91672260))
* **cli:** don't show every row of a partitioned table as changed in diff when it has a new column with a default ([#158](https://github.com/jvandenaardweg/branchkit/issues/158)) ([990e428](https://github.com/jvandenaardweg/branchkit/commit/990e4288f1fa46c608f31e77e957bd6c3bcf03cb))
* **cli:** compare tables with a new column of type `box`, and show values with a long run of joined Korean letters in diff ([#158](https://github.com/jvandenaardweg/branchkit/issues/158)) ([990e428](https://github.com/jvandenaardweg/branchkit/commit/990e4288f1fa46c608f31e77e957bd6c3bcf03cb))
* **cli:** show an error when the connection is lost while shared ids are set up, instead of a stack trace ([#159](https://github.com/jvandenaardweg/branchkit/issues/159)) ([4353b86](https://github.com/jvandenaardweg/branchkit/commit/4353b86b98c14dc6c2e8d29861f959bdb7b4a506))
* **cli:** warn that git does not ignore an env file only when that is so ([#147](https://github.com/jvandenaardweg/branchkit/issues/147)) ([6f8962a](https://github.com/jvandenaardweg/branchkit/commit/6f8962af4460aa741ffb31553709afa6682bba11))

## [0.6.0](https://github.com/jvandenaardweg/branchkit/compare/v0.5.0...v0.6.0) (2026-12-25)


### Features

* **cli:** give every error in --json a fixed code ([#118](https://github.com/jvandenaardweg/branchkit/issues/118)) ([c630932](https://github.com/jvandenaardweg/branchkit/commit/c630932588e2c2593aac82e0842594c9a0e76185))
* **cli:** let a project share its settings with the team in a committed branchkit.json, which config --share writes ([565f16a](https://github.com/jvandenaardweg/branchkit/commit/565f16a8755f6b9b7af6192d0e3778fdb0ee51e1))
* **cli:** show the merges that can be undone with merge --list, and undo an older one with merge --undo and the name of its branch ([#120](https://github.com/jvandenaardweg/branchkit/issues/120)) ([3286e81](https://github.com/jvandenaardweg/branchkit/commit/3286e81a92b0cea8388bd8dc62e7dcbc8f86793c))
* **cli:** remove merge --ref: use merge --skip or a real foreign key instead ([565f16a](https://github.com/jvandenaardweg/branchkit/commit/565f16a8755f6b9b7af6192d0e3778fdb0ee51e1))
* **cli:** keep what was changed after a merge when you undo it, and stop when that is not possible ([#119](https://github.com/jvandenaardweg/branchkit/issues/119)) ([057b6b2](https://github.com/jvandenaardweg/branchkit/commit/057b6b248d46416a2ed4a16a0b51b0b9b0499673))
* **cli:** add merge --plan, which merges only what the dry run showed, and stops when that changed since ([#114](https://github.com/jvandenaardweg/branchkit/issues/114)) ([5d885c3](https://github.com/jvandenaardweg/branchkit/commit/5d885c390b570855dd1c8e03ec706a92fdb58bb9))


### Bug Fixes

* **cli:** don't take a container's health check for an app in check and status ([#123](https://github.com/jvandenaardweg/branchkit/issues/123)) ([a25d2b7](https://github.com/jvandenaardweg/branchkit/commit/a25d2b778307104811918bc779b84026254e446e))
* **cli:** don't take Branchkit's own connections for an app's in check and status ([#124](https://github.com/jvandenaardweg/branchkit/issues/124)) ([5ba19d0](https://github.com/jvandenaardweg/branchkit/commit/5ba19d0d6e081a58a765db488c8b2cbf31c1d880))
* **cli:** keep a database that gets protected while a reset, a rollback or a drop is busy ([#125](https://github.com/jvandenaardweg/branchkit/issues/125)) ([13b999b](https://github.com/jvandenaardweg/branchkit/commit/13b999bb56989a9944e98e1b43509e81c58a9e79))
* **cli:** finish a merge in which very many rows can't come over, and don't take minutes for it on Postgres 13 ([057b6b2](https://github.com/jvandenaardweg/branchkit/commit/057b6b248d46416a2ed4a16a0b51b0b9b0499673))
* **cli:** refuse to write the connection string into git's own files, such as .git/config ([565f16a](https://github.com/jvandenaardweg/branchkit/commit/565f16a8755f6b9b7af6192d0e3778fdb0ee51e1))
* **cli:** say in config that a branch database can't be the base ([#131](https://github.com/jvandenaardweg/branchkit/issues/131)) ([a3369c9](https://github.com/jvandenaardweg/branchkit/commit/a3369c9dc280036fdf7f0b6072dd9edc820c6e91))
* **cli:** say in the AGENTS.md note where to get Branchkit ([#113](https://github.com/jvandenaardweg/branchkit/issues/113)) ([d0c1390](https://github.com/jvandenaardweg/branchkit/commit/d0c1390cda4f3d893681b89eba73d447ad8fd199))
* **cli:** show the env file that has the setting in the interactive view ([#132](https://github.com/jvandenaardweg/branchkit/issues/132)) ([9836d6f](https://github.com/jvandenaardweg/branchkit/commit/9836d6f51b38cd76869c3fdb23d1cb90f4aae374))
* **cli:** stop a merge when something changed between the question and your yes ([#114](https://github.com/jvandenaardweg/branchkit/issues/114)) ([5d885c3](https://github.com/jvandenaardweg/branchkit/commit/5d885c390b570855dd1c8e03ec706a92fdb58bb9))
* **cli:** warn in the interactive view before the only copy of rows is lost ([#130](https://github.com/jvandenaardweg/branchkit/issues/130)) ([0765b15](https://github.com/jvandenaardweg/branchkit/commit/0765b1582022bbd71c8f9101870d9c1dac1eb7c1))

## [0.5.0](https://github.com/jvandenaardweg/branchkit/compare/v0.4.0...v0.5.0) (2026-12-25)


### Features

* **cli:** add an option, off by default, that lets new drop left-over databases 7 days after it first sees that their worktree or branch is gone ([#109](https://github.com/jvandenaardweg/branchkit/issues/109)) ([bceccd4](https://github.com/jvandenaardweg/branchkit/commit/bceccd406606e0358858bc4b9dcf050a60198a0d))
* **cli:** say in new how many databases are left over from removed worktrees and branches ([#109](https://github.com/jvandenaardweg/branchkit/issues/109)) ([bceccd4](https://github.com/jvandenaardweg/branchkit/commit/bceccd406606e0358858bc4b9dcf050a60198a0d))
* **cli:** add protect and unprotect, which keep a branch's database from being dropped or replaced (the interactive view called this pin) ([#104](https://github.com/jvandenaardweg/branchkit/issues/104)) ([309793e](https://github.com/jvandenaardweg/branchkit/commit/309793ef31fba1fab32f50a9c6942e955bac40be))
* **cli:** say in diff and promote what is not compared, such as views, functions and triggers ([#104](https://github.com/jvandenaardweg/branchkit/issues/104)) ([309793e](https://github.com/jvandenaardweg/branchkit/commit/309793ef31fba1fab32f50a9c6942e955bac40be))
* **cli:** start the agent skill also when something can't connect to the database or finds no DATABASE_URL ([#104](https://github.com/jvandenaardweg/branchkit/issues/104)) ([309793e](https://github.com/jvandenaardweg/branchkit/commit/309793ef31fba1fab32f50a9c6942e955bac40be))
* **cli:** add an experimental setting, off by default, that lets branches share ids with the base, so that merge can bring over new rows of several branches ([#102](https://github.com/jvandenaardweg/branchkit/issues/102)) ([e715b87](https://github.com/jvandenaardweg/branchkit/commit/e715b875c1ac32f1a27b109abc6420ee5512fdbe))
* **cli:** call merge experimental, and explain all of it in docs/merge.md ([#102](https://github.com/jvandenaardweg/branchkit/issues/102)) ([e715b87](https://github.com/jvandenaardweg/branchkit/commit/e715b875c1ac32f1a27b109abc6420ee5512fdbe))


### Bug Fixes

* **cli:** make checkpoint save and new --from work while an app keeps connecting ([#104](https://github.com/jvandenaardweg/branchkit/issues/104)) ([309793e](https://github.com/jvandenaardweg/branchkit/commit/309793ef31fba1fab32f50a9c6942e955bac40be))
* **cli:** print a line for a shared git hook file that does nothing for people without branchkit ([#104](https://github.com/jvandenaardweg/branchkit/issues/104)) ([309793e](https://github.com/jvandenaardweg/branchkit/commit/309793ef31fba1fab32f50a9c6942e955bac40be))
* **cli:** show the error when the disk is full during a merge, instead of waiting forever ([#101](https://github.com/jvandenaardweg/branchkit/issues/101)) ([afc948c](https://github.com/jvandenaardweg/branchkit/commit/afc948c15da74551920b26aaf509a72561ae9566))
* **cli:** bring new rows over after a merge that was killed ([#111](https://github.com/jvandenaardweg/branchkit/issues/111)) ([154774c](https://github.com/jvandenaardweg/branchkit/commit/154774ced7fd4747a8e3cb7ff4a0ff3a2dba7faa))
* **cli:** take q right after an action in the view is done ([#111](https://github.com/jvandenaardweg/branchkit/issues/111)) ([154774c](https://github.com/jvandenaardweg/branchkit/commit/154774ced7fd4747a8e3cb7ff4a0ff3a2dba7faa))
* **cli:** end without an error on ctrl+c at a yes/no question ([#111](https://github.com/jvandenaardweg/branchkit/issues/111)) ([154774c](https://github.com/jvandenaardweg/branchkit/commit/154774ced7fd4747a8e3cb7ff4a0ff3a2dba7faa))

## [0.4.0](https://github.com/jvandenaardweg/branchkit/compare/v0.3.0...v0.4.0) (2026-12-24)


### Features

* **cli:** make the agent skill four times shorter ([#95](https://github.com/jvandenaardweg/branchkit/issues/95)) ([1e5c681](https://github.com/jvandenaardweg/branchkit/commit/1e5c681ac86e3158c6c03ddd3cafc744256f645b))
* **cli:** say how many new rows a merge brought over, and warn in rm, prune and reset when a branch has the only copy ([#100](https://github.com/jvandenaardweg/branchkit/issues/100)) ([4a16d00](https://github.com/jvandenaardweg/branchkit/commit/4a16d00797e07cd60c18a87b5130bee871d2e3f9))
* **cli:** show what merges remember in config, and end that with config --forget ([#100](https://github.com/jvandenaardweg/branchkit/issues/100)) ([4a16d00](https://github.com/jvandenaardweg/branchkit/commit/4a16d00797e07cd60c18a87b5130bee871d2e3f9))
* **cli:** merge without a superuser from postgres 15 on, with two grants ([#100](https://github.com/jvandenaardweg/branchkit/issues/100)) ([4a16d00](https://github.com/jvandenaardweg/branchkit/commit/4a16d00797e07cd60c18a87b5130bee871d2e3f9))


### Bug Fixes

* **cli:** never replace, use or drop a database of your own because of its name ([#96](https://github.com/jvandenaardweg/branchkit/issues/96)) ([979ff44](https://github.com/jvandenaardweg/branchkit/commit/979ff441d60b8431a77c1293b57582b93123838d))
* **cli:** keep the branch databases of two clones of a repo apart ([#96](https://github.com/jvandenaardweg/branchkit/issues/96)) ([979ff44](https://github.com/jvandenaardweg/branchkit/commit/979ff441d60b8431a77c1293b57582b93123838d))
* **cli:** keep the old database until the copy is complete in new, reset and checkpoint restore ([#96](https://github.com/jvandenaardweg/branchkit/issues/96)) ([979ff44](https://github.com/jvandenaardweg/branchkit/commit/979ff441d60b8431a77c1293b57582b93123838d))
* **cli:** keep the owners and permissions of the base in promote ([#96](https://github.com/jvandenaardweg/branchkit/issues/96)) ([979ff44](https://github.com/jvandenaardweg/branchkit/commit/979ff441d60b8431a77c1293b57582b93123838d))
* **cli:** refuse to promote when the repo has several migration folders ([#96](https://github.com/jvandenaardweg/branchkit/issues/96)) ([979ff44](https://github.com/jvandenaardweg/branchkit/commit/979ff441d60b8431a77c1293b57582b93123838d))
* **cli:** ask in a merge about changes that a later migration hid ([#96](https://github.com/jvandenaardweg/branchkit/issues/96)) ([979ff44](https://github.com/jvandenaardweg/branchkit/commit/979ff441d60b8431a77c1293b57582b93123838d))
* **cli:** keep the rows of a branch that a merge could not bring over ([#100](https://github.com/jvandenaardweg/branchkit/issues/100)) ([4a16d00](https://github.com/jvandenaardweg/branchkit/commit/4a16d00797e07cd60c18a87b5130bee871d2e3f9))
* **cli:** ask in a merge about a deleted row that the base has again ([#100](https://github.com/jvandenaardweg/branchkit/issues/100)) ([4a16d00](https://github.com/jvandenaardweg/branchkit/commit/4a16d00797e07cd60c18a87b5130bee871d2e3f9))
* **cli:** finish merge --undo for large merges ([#100](https://github.com/jvandenaardweg/branchkit/issues/100)) ([4a16d00](https://github.com/jvandenaardweg/branchkit/commit/4a16d00797e07cd60c18a87b5130bee871d2e3f9))
* **cli:** give a command that works for a migration that drizzle-kit migrate leaves out ([#100](https://github.com/jvandenaardweg/branchkit/issues/100)) ([4a16d00](https://github.com/jvandenaardweg/branchkit/commit/4a16d00797e07cd60c18a87b5130bee871d2e3f9))
* **cli:** recognise more columns that hold an id without a foreign key in a merge ([#100](https://github.com/jvandenaardweg/branchkit/issues/100)) ([4a16d00](https://github.com/jvandenaardweg/branchkit/commit/4a16d00797e07cd60c18a87b5130bee871d2e3f9))
* **cli:** leave a test database alone in new, also when a test run still has to make it ([#99](https://github.com/jvandenaardweg/branchkit/issues/99)) ([e88d354](https://github.com/jvandenaardweg/branchkit/commit/e88d354bcf93ab995aaec10c18f914240b23cbe4))
* **cli:** let only the owner read an env file that branchkit makes ([#99](https://github.com/jvandenaardweg/branchkit/issues/99)) ([e88d354](https://github.com/jvandenaardweg/branchkit/commit/e88d354bcf93ab995aaec10c18f914240b23cbe4))
* **cli:** warn in new and reset when git would commit the connection string ([#97](https://github.com/jvandenaardweg/branchkit/issues/97)) ([1261db1](https://github.com/jvandenaardweg/branchkit/commit/1261db14f1b24d1c7deb4e3f02a9a896cf2df663))
* **cli:** say in rm which env files still lead to the dropped database ([#97](https://github.com/jvandenaardweg/branchkit/issues/97)) ([1261db1](https://github.com/jvandenaardweg/branchkit/commit/1261db14f1b24d1c7deb4e3f02a9a896cf2df663))
* **cli:** warn in status and run of an ignored .env that leads to the base ([#97](https://github.com/jvandenaardweg/branchkit/issues/97)) ([1261db1](https://github.com/jvandenaardweg/branchkit/commit/1261db14f1b24d1c7deb4e3f02a9a896cf2df663))
* **cli:** count the base rows that promote overwrites ([#97](https://github.com/jvandenaardweg/branchkit/issues/97)) ([1261db1](https://github.com/jvandenaardweg/branchkit/commit/1261db14f1b24d1c7deb4e3f02a9a896cf2df663))
* **cli:** say how many connections a command closed ([#97](https://github.com/jvandenaardweg/branchkit/issues/97)) ([1261db1](https://github.com/jvandenaardweg/branchkit/commit/1261db14f1b24d1c7deb4e3f02a9a896cf2df663))
* **cli:** lead run -- psql to the base in the primary checkout ([#97](https://github.com/jvandenaardweg/branchkit/issues/97)) ([1261db1](https://github.com/jvandenaardweg/branchkit/commit/1261db14f1b24d1c7deb4e3f02a9a896cf2df663))
* **cli:** remember --url when no env file has it ([#97](https://github.com/jvandenaardweg/branchkit/issues/97)) ([1261db1](https://github.com/jvandenaardweg/branchkit/commit/1261db14f1b24d1c7deb4e3f02a9a896cf2df663))
* **cli:** say what a command would do when nobody can confirm it ([#95](https://github.com/jvandenaardweg/branchkit/issues/95)) ([1e5c681](https://github.com/jvandenaardweg/branchkit/commit/1e5c681ac86e3158c6c03ddd3cafc744256f645b))

## [0.3.0](https://github.com/jvandenaardweg/branchkit/compare/v0.2.0...v0.3.0) (2026-12-24)


### Features

* **cli:** install as one program, without node or pg_dump ([#69](https://github.com/jvandenaardweg/branchkit/issues/69)) ([a89c42c](https://github.com/jvandenaardweg/branchkit/commit/a89c42ce1165401d1849ff57b6aadc1f4659775d))
* **cli:** let an agent that works alone take a branched database ([d0f009f](https://github.com/jvandenaardweg/branchkit/commit/d0f009f383c569182b493eb92162dc6aaa396ed0))
* **cli:** show every change before and after an update ([d687637](https://github.com/jvandenaardweg/branchkit/commit/d687637655f2bfa9c0c667be50ed83b444117be8))
* **cli:** tell people and agents about a new version once a day ([494f573](https://github.com/jvandenaardweg/branchkit/commit/494f5735064549d922867f69661e6d38876dd295))


### Bug Fixes

* **cli:** call a copy good only when both pg_dump and pg_restore are done ([4c305e0](https://github.com/jvandenaardweg/branchkit/commit/4c305e079f3f352f215b7bf0964aac98ca02f7f1))
* **cli:** copy older postgres servers with newer client tools ([a89c42c](https://github.com/jvandenaardweg/branchkit/commit/a89c42ce1165401d1849ff57b6aadc1f4659775d))
* **cli:** encrypt connections when the connection string asks for it ([#72](https://github.com/jvandenaardweg/branchkit/issues/72)) ([a7e7f89](https://github.com/jvandenaardweg/branchkit/commit/a7e7f89a96510e9dd78f83fee575da1169572796))
* **cli:** find the postgres tools in a sandbox that protects the home folder ([c7c9e5d](https://github.com/jvandenaardweg/branchkit/commit/c7c9e5d99c1d6e0635714101e9e982998a2a8f6b))
* **cli:** give a branch the settings of the base database ([828034a](https://github.com/jvandenaardweg/branchkit/commit/828034a7ad8ee636c9c4141322d94de804a24001))
* **cli:** go on when a clipboard tool ends before it has read everything ([4c305e0](https://github.com/jvandenaardweg/branchkit/commit/4c305e079f3f352f215b7bf0964aac98ca02f7f1))
* **cli:** keep each branch on its own database when it is switched meanwhile ([#79](https://github.com/jvandenaardweg/branchkit/issues/79)) ([030de24](https://github.com/jvandenaardweg/branchkit/commit/030de24c9ae59da08669d61ae15a87a4f9e57d08))
* **cli:** lead a plain psql to the branch database in run and env ([95ea99d](https://github.com/jvandenaardweg/branchkit/commit/95ea99d489cee446683b6d70e12bc15aed36e8d5))
* **cli:** leave a switch alone once the command of run has ended ([4c305e0](https://github.com/jvandenaardweg/branchkit/commit/4c305e079f3f352f215b7bf0964aac98ca02f7f1))
* **cli:** let check --wait look again when an app is only just connecting ([4c305e0](https://github.com/jvandenaardweg/branchkit/commit/4c305e079f3f352f215b7bf0964aac98ca02f7f1))
* **cli:** name node apps on linux as node, not mainthread ([4c305e0](https://github.com/jvandenaardweg/branchkit/commit/4c305e079f3f352f215b7bf0964aac98ca02f7f1))
* **cli:** never leave half a backup that looks like a good one ([#78](https://github.com/jvandenaardweg/branchkit/issues/78)) ([b15e279](https://github.com/jvandenaardweg/branchkit/commit/b15e2793a6ea87e6f99829aeb99934d03cb28ff0))
* **cli:** point an env file with windows line ends and a comment to the branch database ([4c305e0](https://github.com/jvandenaardweg/branchkit/commit/4c305e079f3f352f215b7bf0964aac98ca02f7f1))
* **cli:** read migration names with other letters than ascii ([4c305e0](https://github.com/jvandenaardweg/branchkit/commit/4c305e079f3f352f215b7bf0964aac98ca02f7f1))
* **cli:** refuse an sslrootcert file without a certificate ([#74](https://github.com/jvandenaardweg/branchkit/issues/74)) ([d3e5a99](https://github.com/jvandenaardweg/branchkit/commit/d3e5a99c84256b304fb25f3303b15bfe7ac95f44))
* **cli:** say how to write a percent sign in a connection string ([4c305e0](https://github.com/jvandenaardweg/branchkit/commit/4c305e079f3f352f215b7bf0964aac98ca02f7f1))
* **cli:** say in the skill that new also changes a plain .env ([647359d](https://github.com/jvandenaardweg/branchkit/commit/647359d72ebd399383328625cfb6baafe01ee44b))
* **cli:** say when a sandbox blocks the connection to postgres ([928a18e](https://github.com/jvandenaardweg/branchkit/commit/928a18edf44851867474af12f469c6371dca73e8))
* **cli:** say why pg_dump or pg_restore failed outside the view too ([4c305e0](https://github.com/jvandenaardweg/branchkit/commit/4c305e079f3f352f215b7bf0964aac98ca02f7f1))
* **cli:** show how to get started on a branch, not only in a worktree ([#81](https://github.com/jvandenaardweg/branchkit/issues/81)) ([711acdc](https://github.com/jvandenaardweg/branchkit/commit/711acdc27ecc81402204ae6ac6acd5ffd4ac2d99))
* **cli:** show in config the env file that new changes ([9e4f589](https://github.com/jvandenaardweg/branchkit/commit/9e4f589316e6d9575d4d3c5bf76c9f0b77626ad4))
* **cli:** show rows with a value in a new column in diff ([23e8f75](https://github.com/jvandenaardweg/branchkit/commit/23e8f75c50dae789aecda5ad67f40ab561acaae2))
* **cli:** warn in a merge about loose ids of tables like movies or order_item ([4c305e0](https://github.com/jvandenaardweg/branchkit/commit/4c305e079f3f352f215b7bf0964aac98ca02f7f1))

## [0.2.0](https://github.com/jvandenaardweg/branchkit/compare/v0.1.1...v0.2.0) (2026-12-23)


### ⚠ BREAKING CHANGES

* **cli:** with `--json`, `database` is now the key for the database's name in every command: it replaces `name` in `new`, `reset`, `use-base` and `diff`, `expected` in `check`, `promoted` in `promote`, and `of` and `restored` in `checkpoint` (where `save` had the name of the copy there). `rm` gives `database`, a boolean `dropped`, and its checkpoints by the name you gave them. The row of `diff` has `branch` instead of `worktree`, `config` has `base` instead of `baseDatabase`, and `init` has `file` instead of `settings`. A command that fails prints `{error, refused}`, and a destructive one needs `--yes`.

### Features

* change the license to Apache-2.0 ([#56](https://github.com/jvandenaardweg/branchkit/issues/56)) ([d7b1edb](https://github.com/jvandenaardweg/branchkit/commit/d7b1edbff7dc2beaacb1e99b0daa24f6aaa01be0))
* **cli:** add a git hook that keeps the env file on the branch's database ([9694f97](https://github.com/jvandenaardweg/branchkit/commit/9694f973547151c086acc1ee53ed4149ce4c4c01))
* **cli:** add prune to drop the databases of removed worktrees ([#48](https://github.com/jvandenaardweg/branchkit/issues/48)) ([40934e6](https://github.com/jvandenaardweg/branchkit/commit/40934e6c44eca75e7eef5ffa5db4c47960401b73))
* **cli:** add diff to see what a branch changed in its database ([45a4133](https://github.com/jvandenaardweg/branchkit/commit/45a413387a396273d392b0b796d61e5260f892bb))
* **cli:** add feedback to report a problem or idea on GitHub ([#47](https://github.com/jvandenaardweg/branchkit/issues/47)) ([eb5b997](https://github.com/jvandenaardweg/branchkit/commit/eb5b997aa3c9443e1a22fb96b6a957470676c572))
* **cli:** add merge to bring over only what a branch changed ([#40](https://github.com/jvandenaardweg/branchkit/issues/40)) ([085388e](https://github.com/jvandenaardweg/branchkit/commit/085388e1179a194a41b024d9bcd614956d92cffe))
* **cli:** add promote to make a branch's database the new base ([#30](https://github.com/jvandenaardweg/branchkit/issues/30)) ([b67522a](https://github.com/jvandenaardweg/branchkit/commit/b67522a971288f724e0cda2ccb6c5883704b5463))
* **cli:** add status to show which database a worktree uses ([0842008](https://github.com/jvandenaardweg/branchkit/commit/084200834d012a39a25ccb78bd5a28bb90b357d6))
* **cli:** give a branch without a worktree a database of its own ([b444cbe](https://github.com/jvandenaardweg/branchkit/commit/b444cbedd691d456f783afcb54050f0cf83c80d7))
* **cli:** give every command the same kind of JSON ([40a71f0](https://github.com/jvandenaardweg/branchkit/commit/40a71f03d75666095191246fb84d46c13cc9c97c))
* **cli:** give new and reset base's data as it is at that moment ([#20](https://github.com/jvandenaardweg/branchkit/issues/20)) ([27e33aa](https://github.com/jvandenaardweg/branchkit/commit/27e33aa96323f40d63ee4acbc5acad18da9353c2))
* **cli:** let diff take a branch name, as merge does ([609ef37](https://github.com/jvandenaardweg/branchkit/commit/609ef37f699f9b702f44347c37341e838757038d))
* **cli:** point git words and branch names to the right command ([d870acb](https://github.com/jvandenaardweg/branchkit/commit/d870acbe9c5ac8276595d262cf8929a45d30c704))
* **cli:** show every loading indicator in the same style ([a8655ed](https://github.com/jvandenaardweg/branchkit/commit/a8655ed8ebc33ba4193157fb708f6fdcfb1706c0))
* **cli:** show how far diff and promote are while they compare ([49c9c29](https://github.com/jvandenaardweg/branchkit/commit/49c9c29ada700ddf66d027e4e5cd518d4a390742))


### Bug Fixes

* **cli:** ask nothing in `run --json`, and refuse until a database is chosen ([40a71f0](https://github.com/jvandenaardweg/branchkit/commit/40a71f03d75666095191246fb84d46c13cc9c97c))
* **cli:** find node from the git hook in git apps with a short PATH ([8038c77](https://github.com/jvandenaardweg/branchkit/commit/8038c7716df1a9294f682bc3de4ec35939906312))
* **cli:** find the worktrees of a bare repository and the folder of a submodule ([110fae3](https://github.com/jvandenaardweg/branchkit/commit/110fae33b300ba731dbc9dcbfc16f8adf32cf863))
* **cli:** keep the database of a branch that is renamed ([#53](https://github.com/jvandenaardweg/branchkit/issues/53)) ([e5d45b4](https://github.com/jvandenaardweg/branchkit/commit/e5d45b4ad816787cf780c8bc3ab482f4cc6d011e))
* **cli:** warn when env files lead to another branch's database ([#53](https://github.com/jvandenaardweg/branchkit/issues/53)) ([e5d45b4](https://github.com/jvandenaardweg/branchkit/commit/e5d45b4ad816787cf780c8bc3ab482f4cc6d011e))
* **cli:** show in ls which branch a database is of after a switch ([#53](https://github.com/jvandenaardweg/branchkit/issues/53)) ([e5d45b4](https://github.com/jvandenaardweg/branchkit/commit/e5d45b4ad816787cf780c8bc3ab482f4cc6d011e))
* **cli:** keep the database of a branch stored with other capitals ([339a12d](https://github.com/jvandenaardweg/branchkit/commit/339a12d6734d1bfeb7e8f4cc19e7b37b88730180))
* **cli:** leave a database of another project alone when its name looks like one of this project ([40a71f0](https://github.com/jvandenaardweg/branchkit/commit/40a71f03d75666095191246fb84d46c13cc9c97c))
* **cli:** leave a leftover database alone in a primary checkout that works on the base ([40a71f0](https://github.com/jvandenaardweg/branchkit/commit/40a71f03d75666095191246fb84d46c13cc9c97c))
* **cli:** let the interactive view create and fork a database for a branch in the primary checkout ([40a71f0](https://github.com/jvandenaardweg/branchkit/commit/40a71f03d75666095191246fb84d46c13cc9c97c))
* **cli:** never call another clone's live database an orphan ([#62](https://github.com/jvandenaardweg/branchkit/issues/62)) ([7af8951](https://github.com/jvandenaardweg/branchkit/commit/7af8951909ebde50cc643fc7584d8be468be2dd8))
* **cli:** see a running Next.js 16 app in check on Ubuntu ([a64caa2](https://github.com/jvandenaardweg/branchkit/commit/a64caa2dae135e86df3fc52dc82c30f0312032b6))
* **cli:** warn when a branch's env file still leads to the base ([d2dd6b0](https://github.com/jvandenaardweg/branchkit/commit/d2dd6b072e91922006d2b91cf458f88d159a00f9))
* **core:** leave out the tables that Prisma 8.0 keeps for itself ([8a66e69](https://github.com/jvandenaardweg/branchkit/commit/8a66e6903e2d3f718b909b2eb49b6da9de97f09d))
* **core:** report a lost database connection instead of crashing ([80009e2](https://github.com/jvandenaardweg/branchkit/commit/80009e2894b9e1de4a7b7e3aabcefa069ce5936d))
* **core:** stop the comparison in Postgres too on ctrl+c ([aedcf6e](https://github.com/jvandenaardweg/branchkit/commit/aedcf6e1398fd49857c7a00641c72d931ae9eae0))


### Performance Improvements

* **core:** compare databases with large tables faster ([45e1d6b](https://github.com/jvandenaardweg/branchkit/commit/45e1d6beaa7db093d0dd8f0d120514c0b46cf59e))
* **core:** share files between databases on Postgres 18 and later ([b1fc07b](https://github.com/jvandenaardweg/branchkit/commit/b1fc07b0c6ff60b54895cb09c9afc68e822778a5))
* **core:** swap a promoted database in with renames ([78b046e](https://github.com/jvandenaardweg/branchkit/commit/78b046e6bccc9111166c88100e8d350c1728923d))

## [0.1.1](https://github.com/jvandenaardweg/branchkit/compare/v0.1.0...v0.1.1) (2026-12-22)


### Bug Fixes

* **cli:** make the install script shorter and list what it changes ([#14](https://github.com/jvandenaardweg/branchkit/issues/14)) ([5958d1e](https://github.com/jvandenaardweg/branchkit/commit/5958d1e5043253c7f75e09e52d69d7d78cb9076c))

## 0.1.0 (2026-12-22)

The first public release of the Branchkit CLI: git-style database branching for your local Postgres, made for working with AI agents.

### Branches

- `branchkit new` gives a git worktree its own copy of your development database, data included, and writes the connection string into its env file.
- `branchkit new --from <branch>` starts from another branch's database instead.
- `branchkit use-base` keeps a worktree on the shared database.
- `branchkit rm` drops a branch's database when you are done.

### Save points

- `branchkit checkpoint` saves a database before a risky change and restores it afterwards.
- `branchkit reset` replaces a branch's database with a fresh copy.

### Overview

- `branchkit` shows every database, where it came from, and how its Prisma or Drizzle migrations compare with your main branch. Prisma 8 is included.
- `branchkit check` asks Postgres which database your running app uses.

### AI agents

- An agent skill for Claude Code, Codex, OpenCode, Grok Build, Antigravity and GitHub Copilot makes the agent ask "a branched database, or the shared one?" before it changes data.
- `branchkit run` starts a command on the right database. It refuses to run for an agent until that question has an answer.
- Commands give their results as JSON with `--json`.

### Requirements

macOS or Linux, Node 22 or newer, PostgreSQL 13 or newer, and the `pg_dump` and `pg_restore` of your server's version. `branchkit update` installs new versions.
