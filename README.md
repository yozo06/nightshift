# nightshift

Night Shift helps one engineer stay on top of their own work. It reads, counts and drafts while the owner is away, and it
asks the owner when it must. It never sends anything for them: every post, approval, merge or push waits for the owner's own press.

## Early days

This is an early copy, made public a few files at a time. Most of the tool still lives in a private working copy and
comes here only once its hosts, names and folders have moved into a settings file. Expect gaps.

## The two halves

- **The page.** One web page the owner opens on their phone or computer. It shows what is waiting for the owner, what changed
  overnight and the deputy's questions, and it records their answers.
- **The deputy.** Scripts and read-only agent workflows on the owner's own machine. They look at the owner's repositories and pull
  requests, count what happened, and draft reviews and notes.

The halves never call each other. They meet only through small documents in the page's database, and each document
has one writer: the page writes answers, settings and requests; the deputy writes state, days, reviews and runs.

## Settings

Everything private (repository folder, hosts, account names, the page id) goes in a `config.json` that never enters
this repository. `config.example.json` lists the keys with neutral values.

## Contributing

Read `DIRECTION.md` first. `tools/export-public.mjs` makes the public copy: it copies only the files named in
`public-manifest.json` and fails if any of them matches a private deny list.
The scan cannot see text that is encoded, reversed, or built at run time from pieces, so none of that belongs in the public copy.
The folder beside the export output is never zipped or published, and a `.partial-` folder is not a scanned tree.
