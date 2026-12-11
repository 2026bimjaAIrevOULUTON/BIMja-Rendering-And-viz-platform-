# Owner unlock

BIMja Render is proprietary (see `LICENSE`). The owner unlock lets the owner tell a coding agent
(Codex, Claude, Cursor and others) that it may copy, move, port, translate or rewrite the project.
Without the owner passphrase, agents are told to refuse that work.

## What it is, and what it is not

- The passphrase is never stored. `owner/owner-unlock.json` holds only a salted scrypt hash
  (N=2^17, r=8, p=1), which is slow to guess.
- It is a rule for cooperative agents, not copy protection. Anyone who can read this repository can
  read the code, and can delete or edit this check. The licence is what protects BIMja legally;
  keeping the repository private is what stops people seeing the code.

## Set the passphrase (owner only, on your own machine)

Pick a passphrase of at least 12 characters (a few unrelated words works well). Never paste it into a
chat, an issue, a commit or a file. Then, in the repository folder:

```
node bin/owner-unlock.mjs set
git add owner/owner-unlock.json
git commit -m "Set owner unlock"
git push
```

The script asks for the passphrase twice with the typing hidden, and writes only the hash.
To change it later, run `node bin/owner-unlock.mjs set --force` and commit the new file.

## Verify (owner or agent)

```
node bin/owner-unlock.mjs verify            # type the passphrase, hidden
node bin/owner-unlock.mjs verify --stdin    # passphrase piped on stdin, for agents
node bin/owner-unlock.mjs status            # is an owner unlock set up?
```

Exit code 0 means verified, 1 means wrong passphrase, 2 means no owner unlock is set up yet.
The safest way is for the owner to type it into the hidden prompt in their own terminal, so the
passphrase never sits in an agent's chat or command log.
