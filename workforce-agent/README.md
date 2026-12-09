# workforce-agent

Run Claude Code or Codex on this computer and interact with its native terminal from Excelsior. Sessions use the provider CLI, login, tools, files, and permissions of the operating system account running the agent.

1. Install Node.js 20.17 or later and sign in to the provider CLI you want to use. The agent looks for `claude` and `codex` on PATH.
2. Open **Coding sessions → Register machine** in Excelsior. Enter a machine name and create a pairing code.
3. Run the install command displayed in Excelsior. The Workforce server supplies the package. From the directory where coding tasks should run, register and paste the code at the prompt.

   ```sh
   workforce-agent register --server https://workforce.example/workforce-api --workspace .
   workforce-agent start
   ```

4. Keep the agent running. Select the machine in Excelsior, choose Claude Code or Codex, and start a session. You can close the tab and reattach to a running session. **End session** terminates the selected provider process. Stopping the agent ends its live terminals. Each provider manages its own saved conversations.

Each registration belongs to one Workforce user in one organization and selects one starting directory. The provider's sandbox and approval settings govern its access. The agent opens an outbound WebSocket and reconnects after a connection loss. Terminal input and output travel through the Workforce server and Redis relay. The agent keeps the terminal screen in memory for reattachment.

Registration credentials are stored in `~/.workforce-agent/config.json`. To register another directory or replace a revoked registration, choose a different file with `--config <file>` on both commands. To disconnect a machine, use **Revoke registration** in Excelsior. Connected agents check their registration every ten seconds.

For a local server, use `http://localhost:8084/workforce-api`. Remote connections use HTTPS. No inbound port on the coding machine is required.
