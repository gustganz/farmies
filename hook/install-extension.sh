#!/bin/sh
# Installs the Farmies companion extension into an editor server in WSL (copied there by the app).
# $1: the server's directory in $HOME (.cursor-server, .vscode-server, ...).

# newest server: cli/servers/<build>/server/bin (newer layout) or bin/<commit>/bin
bin=$(ls -td "$HOME/$1"/cli/servers/*/server/bin/*-server "$HOME/$1"/bin/*/bin/*-server 2>/dev/null | head -n 1)
[ -n "$bin" ] || { echo "no server in ~/$1"; exit 1; }
vsix="$HOME/.farmies/farmies-terminal.vsix"
ext="$HOME/$1/extensions"
"$bin" --install-extension "$vsix" --force && exit 0

# The server may still list an earlier copy that it cannot remove ("Please restart ... before
# reinstalling", e.g. a folder that is gone or half deleted, or one marked as uninstalled): remove
# every trace of the companion extension and try once more.
echo "--- cleaning up and trying again"
rm -rf "$ext"/gustganz.farmies-terminal-*
node="$(dirname "$bin")/../node"
[ -x "$node" ] || node=node
"$node" -e '
const fs = require("fs");
const dir = process.argv[1];
const ours = (key) => String(key).toLowerCase().startsWith("gustganz.farmies-terminal");
const edit = (name, change) => {
  const file = dir + "/" + name;
  try {
    fs.writeFileSync(file, JSON.stringify(change(JSON.parse(fs.readFileSync(file, "utf8")))));
  } catch (e) {
    if (e.code !== "ENOENT") console.log(name + ": " + e.message);
  }
};
edit("extensions.json", (list) => list.filter((e) => !ours(e.identifier && e.identifier.id)));
edit(".obsolete", (map) => Object.fromEntries(Object.entries(map).filter(([key]) => !ours(key))));
' "$ext"
"$bin" --install-extension "$vsix" --force && exit 0

# still failing: what the server sees, for the error report
echo "--- $ext"
ls -la "$ext" 2>&1 | grep -i farmies
grep -o '"[^"]*farmies[^"]*"' "$ext/.obsolete" "$ext/extensions.json" 2>&1
exit 1
