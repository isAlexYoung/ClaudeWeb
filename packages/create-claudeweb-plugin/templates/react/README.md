# __DISPLAY_NAME__

A ClaudeWeb plugin (plugin API v3) written in React. It adds a section to the right-hand
inspector and a command to the command palette. Vite builds `src/index.jsx` into
`dist/index.js`; React, React DOM and the `@claudeweb/ui` components are ClaudeWeb's own,
so they are not bundled.

## Try it

```
npm install
npm run dev        # rebuilds dist/index.js on every save
```

Then, in ClaudeWeb, open Settings > Extensions > Add > Plugin > "Load a plugin from a
development folder" and enter this folder's absolute path. ClaudeWeb reloads the plugin
when `dist/index.js` changes. Output and errors appear in Settings > Extensions > Details > Logs.

## Publish

```
npm run build
npx claudeweb-plugin check
```

Push the folder to a Git repository (`dist/` can stay ignored: ClaudeWeb runs
`npm install --ignore-scripts` and `npm run build` when it installs the plugin, after the user
confirms). Components ClaudeWeb shares: Badge, Button, Card, CardContent, CardFooter,
CardHeader, CardTitle, Dialog, DialogContent, DialogTitle, DialogTrigger, Input, Tooltip; and on
hosts with the `shared-ui-v2` capability also Switch, Select, Slider, Tabs (TabsList, TabsTrigger,
TabsContent), EmptyState and Icon (add "shared-ui-v2" to `requiredCapabilities` if you use them).
