# Personal settings, MCP servers and plugins in the IRL Agent client

The client reads its configuration from `$IRL_HOME/config`. `IRL_HOME` is `~/.irl-agent` unless the setup installed the client elsewhere. A configuration in a project folder, or of a separate OpenCode installation, does not load (ARCHITECTURE.md section 9.7).

| File or folder in `$IRL_HOME/config` | Purpose | On an update |
|---|---|---|
| `opencode.json` | Personal settings, MCP servers and plugins | Created when it is missing, and never changed after that |
| `cli.json` | Choices for the terminal interface | Created when it is missing, and never changed after that |
| `skills/`, `agents/`, `commands/`, `AGENTS.md` | Personal skills, agents, commands and instructions | Never touched |
| `opencode.jsonc` | The settings shipped with the client | Replaced |
| `plugins/irl-start/` | A part of the client that keeps a prompt sent during the start for the lab's model. Other plugins in `plugins/` are personal. | Replaced |

Changes to `opencode.jsonc` are lost at the next update. Keep `opencode.json` in place, even when it is empty (`{}`): without it, the commands below write to `opencode.jsonc`.

## Add an MCP server

```
irl mcp add <name> -- <command> <arguments>
irl mcp add <name> --url <address>
```

The first form adds a server that runs on the laptop, and the second a remote one. To remove a server, delete its entry under `mcp.servers` in `opencode.json`.

In the client, `/mcps` shows each server with its status and opens the sign-in of a server that needs one. `irl mcp auth <name>` also signs in to a remote server. In this version, `irl mcp list` and `irl mcp logout` find no servers, because each reads the list before the servers load.

## Add or remove a plugin

```
irl plugin add <npm package or Git address>
irl plugin remove <npm package or Git address>
```

For a plugin in a local folder, add the full path of the folder to the `plugins` list in `opencode.json`. The client's own plugin loads beside the personal ones. In the client, `/plugins` lists them and can update them. In this version, `irl plugin list`, `irl plugin check` and `irl plugin update` do not find these plugins, for the same reason as `irl mcp list`. A plugin runs with the rights of the person who starts the client, so add only plugins from a trusted source.

## Change a setting

Settings use the format of OpenCode's `opencode.json`. The client reads `opencode.json` first and the shipped `opencode.jsonc` second, which has these effects:

- A setting that only `opencode.json` holds applies.
- `model`, `websearch` and `experimental` keep the shipped values, because the shipped file sets them too. The model for a session is chosen in the client. To limit web search, use a rule for an agent ("Choose whether the agent uses the web" below).
- For `permissions`, the last matching rule applies, and the shipped rules come last. To change a shipped rule, set it for an agent. This example lets the Build agent run `git push` without a question:

  ```json
  {
    "agents": {
      "build": {
        "permissions": [{ "action": "shell", "resource": "git push *", "effect": "allow" }]
      }
    }
  }
  ```

Such a rule for "allow" removes a question that protects the laptop it is set on. The limits of the IRL service do not change, because the service enforces them itself.

## Choose which commands ask first

From release 0.6.2 on, the agent runs commands in the project without a question. It still asks before a command that does one of these:

- deletes files or discards changes, such as `rm`, `del` or `git reset --hard`
- runs `git push`
- uses administrator rights, such as `sudo`
- names a web address, or uses `curl`, `wget`, `ssh`, `scp` or `rsync` to reach another computer
- names a folder outside the project, or `.opencode`
- from release 0.9.0 on: sends or publishes in another way, such as `nc`, `sftp`, `nslookup`, `gh issue create`, `docker push` or `npm publish`
- from release 0.9.0 on: shows a stored password or token, such as `gh auth token`, or leaves something that runs later, such as `crontab`
- from release 0.9.0 on: reads or changes a file outside the project through a link in the project, or goes through the files of a project that holds such a link
- from release 0.9.0 on: names the hooks or the configuration in `.git`, changes a setting of git other than your name and a few harmless ones, or adds a remote
- from release 0.9.0 on: gives a shell a command that is not visible, such as `base64 -d x | sh`
- runs later without you, as an automation

In a question, "Always allow" settles later questions of the same kind for that project. It does not for the cases above that start with release 0.9.0, nor for an automation: those ask each time, and the question offers no "Always allow". Two of them do offer it: a link, and a command that names `.git/hooks` or `.git/config`. Up to release 0.6.1, every command asks.

The questions guard against mistakes. A script that a command starts can still do any of these things without a question, so read what the agent runs in a project from an unknown source.

- **A question before every command.** Add this rule to `opencode.json`, and repeat it for each other agent in use, such as `general` or `plan`:

  ```json
  {
    "agents": {
      "build": {
        "permissions": [{ "action": "shell", "resource": "*", "effect": "ask" }]
      }
    }
  }
  ```

- **No questions at all.** Start the client with `irl --auto` for one session, or open `/settings` in the client and set `Permissions` to `auto accept`, which `irl-update` keeps. It then answers every question with yes, including those before deleting files.

## Choose whether the agent uses the web

From release 0.7.0 on, the agent fetches web pages and searches the web without a question. Up to release 0.6.2, every page fetch asks first and web search is off.

A search query goes to an outside search company. When Claude Agent is connected, a search can also go to Anthropic through your own Claude plan, and a rule against web search prevents that. The address of a page goes to the server of that page. Both can carry text from the project. A page can also try to steer the agent.

- **A question before every fetch and search.** Add these rules to `opencode.json`, and repeat them for each other agent in use, such as `general`, `plan` or `explore`:

  ```json
  {
    "agents": {
      "build": {
        "permissions": [
          { "action": "webfetch", "resource": "*", "effect": "ask" },
          { "action": "websearch", "resource": "*", "effect": "ask" }
        ]
      }
    }
  }
  ```

- **No web access through these tools.** Use the same rules with `"deny"` in place of `"ask"`. To limit only one of the two, leave out the other rule.

From release 0.9.0 on, the client asks before it fetches an address or searches for a text that holds a secret from a `.env` file of the project or from a variable of your shell. The question shows the address, or says that a script holds a secret. No rule with `"allow"` turns it off.

A script that the agent runs can also make web requests, under the `webfetch` rules. The client asks before each one that sends data, which is any method other than `GET` and `HEAD`. A rule of your own with `"allow"`, or "Always allow" in the question, does not turn this question off. A rule with `"deny"` refuses the request.

The rules apply only to the agents that have them. They do not cover shell commands. A command that names a web address, or uses a program such as `curl`, has its own question.
