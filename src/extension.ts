import * as vscode from "vscode";
import { exec } from "child_process";
import { promisify } from "util";

const execAsync = promisify(exec);

interface GitHubAccount {
  label: string;
  name: string;
  email: string;
  ghAccount?: string;
}

let statusBarItem: vscode.StatusBarItem;

export function activate(context: vscode.ExtensionContext) {
  statusBarItem = vscode.window.createStatusBarItem(
    vscode.StatusBarAlignment.Left,
    50
  );
  statusBarItem.command = "githubAccountSwitcher.switch";
  statusBarItem.tooltip = "Click to switch GitHub account";
  context.subscriptions.push(statusBarItem);

  updateStatusBar(context);
  autoSwitchOnWorkspaceOpen(context);

  context.subscriptions.push(
    vscode.commands.registerCommand(
      "githubAccountSwitcher.switch",
      () => switchAccount(context)
    ),
    vscode.commands.registerCommand(
      "githubAccountSwitcher.addAccount",
      () => addAccount()
    ),
    vscode.commands.registerCommand(
      "githubAccountSwitcher.removeAccount",
      () => removeAccount()
    ),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration("githubAccountSwitcher")) {
        updateStatusBar(context);
      }
    })
  );
}

function getAccounts(): GitHubAccount[] {
  const config = vscode.workspace.getConfiguration("githubAccountSwitcher");
  return config.get<GitHubAccount[]>("accounts", []);
}

function getActiveLabel(context: vscode.ExtensionContext): string | undefined {
  return context.globalState.get<string>("activeAccountLabel");
}

async function updateStatusBar(context: vscode.ExtensionContext) {
  const accounts = getAccounts();
  if (accounts.length === 0) {
    statusBarItem.hide();
    return;
  }

  const activeLabel = getActiveLabel(context);
  const active = accounts.find((a) => a.label === activeLabel);

  if (active) {
    statusBarItem.text = `$(github) ${active.label}`;
  } else {
    // Try to detect from current git config
    const detected = await detectCurrentAccount(accounts);
    if (detected) {
      await context.globalState.update("activeAccountLabel", detected.label);
      statusBarItem.text = `$(github) ${detected.label}`;
    } else {
      statusBarItem.text = "$(github) No account";
    }
  }
  statusBarItem.show();
}

async function detectCurrentAccount(
  accounts: GitHubAccount[]
): Promise<GitHubAccount | undefined> {
  const cwd = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
  if (!cwd) return undefined;

  try {
    const { stdout } = await execAsync("git config user.email", { cwd });
    const email = stdout.trim();
    return accounts.find((a) => a.email === email);
  } catch {
    return undefined;
  }
}

async function switchAccount(context: vscode.ExtensionContext) {
  const accounts = getAccounts();
  if (accounts.length === 0) {
    const action = await vscode.window.showInformationMessage(
      "No GitHub accounts configured. Add one now?",
      "Add Account",
      "Cancel"
    );
    if (action === "Add Account") {
      await addAccount();
    }
    return;
  }

  const activeLabel = getActiveLabel(context);
  const items: vscode.QuickPickItem[] = accounts.map((a) => ({
    label: a.label,
    description: `${a.name} <${a.email}>`,
    detail: a.label === activeLabel ? "$(check) Active" : undefined,
  }));

  const picked = await vscode.window.showQuickPick(items, {
    placeHolder: "Select a GitHub account to switch to",
  });

  if (!picked) return;

  const account = accounts.find((a) => a.label === picked.label);
  if (!account) return;

  const cwd = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
  if (!cwd) {
    vscode.window.showErrorMessage("No workspace folder open.");
    return;
  }

  try {
    await execAsync(`git config user.name "${account.name}"`, { cwd });
    await execAsync(`git config user.email "${account.email}"`, { cwd });

    const config = vscode.workspace.getConfiguration("githubAccountSwitcher");
    const switchGh = config.get<boolean>("switchGhCli", true);

    if (switchGh && account.ghAccount) {
      try {
        await execAsync(
          `gh auth switch --user "${account.ghAccount}"`,
          { cwd }
        );
      } catch {
        vscode.window.showWarningMessage(
          `Git config updated, but 'gh auth switch' failed. Is the gh CLI installed and authenticated?`
        );
      }
    }

    await context.globalState.update("activeAccountLabel", account.label);
    updateStatusBar(context);

    vscode.window.showInformationMessage(
      `Switched to ${account.label} (${account.name} <${account.email}>)`
    );
  } catch (err) {
    vscode.window.showErrorMessage(
      `Failed to switch account: ${err instanceof Error ? err.message : String(err)}`
    );
  }
}

async function addAccount() {
  const label = await vscode.window.showInputBox({
    prompt: "Account label (e.g. 'Work' or 'Personal')",
    placeHolder: "Work",
  });
  if (!label) return;

  const name = await vscode.window.showInputBox({
    prompt: "Git user.name",
    placeHolder: "John Doe",
  });
  if (!name) return;

  const email = await vscode.window.showInputBox({
    prompt: "Git user.email",
    placeHolder: "john@example.com",
  });
  if (!email) return;

  const ghAccount = await vscode.window.showInputBox({
    prompt: "GitHub username for gh CLI (optional, press Enter to skip)",
    placeHolder: "johndoe",
  });

  const account: GitHubAccount = { label, name, email };
  if (ghAccount) {
    account.ghAccount = ghAccount;
  }

  const config = vscode.workspace.getConfiguration("githubAccountSwitcher");
  const accounts = [...config.get<GitHubAccount[]>("accounts", []), account];
  await config.update("accounts", accounts, vscode.ConfigurationTarget.Global);

  vscode.window.showInformationMessage(`Added account "${label}".`);
}

async function removeAccount() {
  const accounts = getAccounts();
  if (accounts.length === 0) {
    vscode.window.showInformationMessage("No accounts to remove.");
    return;
  }

  const items = accounts.map((a) => ({
    label: a.label,
    description: `${a.name} <${a.email}>`,
  }));

  const picked = await vscode.window.showQuickPick(items, {
    placeHolder: "Select an account to remove",
  });

  if (!picked) return;

  const config = vscode.workspace.getConfiguration("githubAccountSwitcher");
  const remaining = accounts.filter((a) => a.label !== picked.label);
  await config.update(
    "accounts",
    remaining,
    vscode.ConfigurationTarget.Global
  );

  vscode.window.showInformationMessage(`Removed account "${picked.label}".`);
}

async function autoSwitchOnWorkspaceOpen(context: vscode.ExtensionContext) {
  const accounts = getAccounts();
  if (accounts.length === 0) return;

  const detected = await detectCurrentAccount(accounts);
  if (!detected?.ghAccount) return;

  // Check if gh CLI is already on the right account
  try {
    const { stdout } = await execAsync("gh auth status 2>&1");
    const activeMatch = stdout.match(
      /Logged in to github\.com account (\S+).*Active account: true/s
    );
    if (activeMatch && activeMatch[1] === detected.ghAccount) return;

    await execAsync(`gh auth switch --user "${detected.ghAccount}"`);
    await context.globalState.update("activeAccountLabel", detected.label);
    updateStatusBar(context);
  } catch {
    // gh CLI not available or not logged in — silently skip
  }
}

export function deactivate() {
  statusBarItem?.dispose();
}
