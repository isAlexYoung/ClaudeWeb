# __DISPLAY_NAME__

A ClaudeWeb plugin (plugin API v3). It counts finished Claude turns, shows the count in a corner
badge, and keeps it in server storage so every device sees the same number.

## Try it

1. Put this folder on the machine that runs ClaudeWeb.
2. In ClaudeWeb, open Settings > Extensions > Add > Plugin > "Load a plugin from a development folder"
   and enter the folder's absolute path.
3. Grant `storage:server` when ClaudeWeb asks for it.

ClaudeWeb reloads the plugin whenever you save a file here. Output and errors appear in
Settings > Extensions > Details > Logs.

## Check before publishing

```
npx claudeweb-plugin check
```

Push the folder to a Git repository. Others can then install it from Settings > Extensions > Add > Plugin.
