import * as vscode from "vscode";
import { ChatController } from "../host/chatController";
import { ChatViewProvider } from "./chatViewProvider";

let controller: ChatController | undefined;

export function activate(context: vscode.ExtensionContext): void {
  const output = vscode.window.createOutputChannel("PiG");
  const statusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
  statusBar.command = "pig.focusChat";
  statusBar.text = "PiG";
  statusBar.tooltip = "Open PiG chat";
  statusBar.show();

  controller = new ChatController(context, output, statusBar);
  const provider = new ChatViewProvider(controller, context.extensionUri);

  context.subscriptions.push(
    output,
    vscode.window.registerWebviewViewProvider(ChatViewProvider.viewType, provider, {
      webviewOptions: { retainContextWhenHidden: true },
    }),
    vscode.commands.registerCommand("pig.focusChat", () => controller?.focus()),
    vscode.commands.registerCommand("pig.newChat", async () => {
      await controller?.focus();
      await controller?.newSession();
    }),
    vscode.commands.registerCommand("pig.resumeSession", async () => {
      await controller?.focus();
      await controller?.resumeSession();
    }),
    vscode.commands.registerCommand("pig.addSelection", () => controller?.addSelectionToChat()),
    vscode.commands.registerCommand("pig.explainSelection", () => controller?.sendSelectionTask("explain")),
    vscode.commands.registerCommand("pig.fixSelection", () => controller?.sendSelectionTask("fix")),
    vscode.commands.registerCommand("pig.abort", () => controller?.abort()),
    vscode.commands.registerCommand("pig.pickModel", () => controller?.pickModelQuickPick()),
    vscode.commands.registerCommand("pig.restart", () => controller?.restart()),
    vscode.commands.registerCommand("pig.openSettings", () => controller?.openSettings())
  );
}

export function deactivate(): void {
  controller?.dispose();
  controller = undefined;
}
