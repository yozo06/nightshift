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

Everything private (repository folder, hosts, account names, the page id) goes in a `config.json` in the tool's root
folder (the one above `tools/`) that never enters this repository. `config.example.json` lists the keys with neutral
values. The tools read it through `tools/settings.mjs` (`tools/now.mjs` also reads three of its keys directly). There is no built-in value to fall back on: a tool that
needs a key the file does not hold stops with one line naming the key. No password, token or key goes in this file; the
tools do not handle those at all.

| Key | What it is for |
| --- | --- |
| `authorId` | The owner's account name on the code host. It is used to tell the owner's merged pull requests from others, and it is added to the names the privacy filter masks. |
| `repository` | The repository's name on the code host. Pull request lists and activity are matched to it. |
| `projectKey` | The code host's key for the project that holds the repository. |
| `releaseBranch` | The branch that merged pull requests land on. |
| `repoPath` | The folder of the owner's clone of the repository. Reviews read it with git; nothing in it is ever changed. |
| `prLinkBase` | The start of a pull request's web link (it ends with a slash; the number follows). It must start with `http://` or `https://`. |
| `pageSlug` | The id of the hosted page's database, the one place the page and the machine side meet. |
| `botAccounts` | Accounts on the code host that are robots, not people. The team view leaves them out. |
| `recordsRoot` | The folder where the app keeps its session records. The tools read them to check what was sent and to count what a run used. |
| `knownWords` | Optional. Words of your own (product, company) that the privacy filter must never mask as if they were a person's name. |

## Contributing

Read `DIRECTION.md` first. `tools/export-public.mjs` makes the public copy: it copies only the files named in
`public-manifest.json` and fails if any of them matches a private deny list.
The scan cannot see text that is encoded, reversed, or built at run time from pieces, so none of that belongs in the public copy.
The folder beside the export output is never zipped or published, and a `.partial-` folder is not a scanned tree.
