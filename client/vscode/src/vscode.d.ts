/** The parts of VS Code's `vscode` module that `extension.ts` uses, so the client needs no `@types/vscode` (PA-99). */
declare module "vscode" {
  export interface Disposable {
    dispose(): unknown;
  }

  export interface ExtensionContext {
    readonly subscriptions: Disposable[];
  }

  export interface Position {
    readonly line: number;
    readonly character: number;
  }

  export interface Selection {
    readonly start: Position;
    readonly end: Position;
    readonly isEmpty: boolean;
  }

  export interface Uri {}

  export interface TextDocument {
    readonly uri: Uri;
  }

  export interface TextEditor {
    readonly document: TextDocument;
    readonly selection: Selection;
  }

  export interface WorkspaceFolder {
    readonly name: string;
  }

  export interface Terminal {
    readonly name: string;
    show(preserveFocus?: boolean): void;
    sendText(text: string, shouldExecute?: boolean): void;
  }

  export enum ViewColumn {
    Beside = -2,
  }

  export interface TerminalOptions {
    name?: string;
    location?: { viewColumn: ViewColumn; preserveFocus?: boolean };
    env?: { [key: string]: string | null | undefined };
  }

  export namespace commands {
    function registerCommand(command: string, callback: (...args: unknown[]) => unknown): Disposable;
  }

  export namespace window {
    const terminals: readonly Terminal[];
    const activeTerminal: Terminal | undefined;
    const activeTextEditor: TextEditor | undefined;
    function createTerminal(options: TerminalOptions): Terminal;
  }

  export namespace workspace {
    function getWorkspaceFolder(uri: Uri): WorkspaceFolder | undefined;
    function asRelativePath(pathOrUri: string | Uri): string;
  }
}
