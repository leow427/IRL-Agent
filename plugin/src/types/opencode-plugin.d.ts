/**
 * The parts of OpenCode's plugin API that the IRL plugin uses (PA-101), copied from the type files of `@opencode/plugin`
 * 2.5.1, which is not installed. Shapes follow 2.5.1. Effect's branded identifiers are plain strings here, and members
 * the plan does not use are left out. Each OpenCode upgrade checks this file again against the new release (D-17).
 */

declare module "@opencode/plugin/rpc" {
  export namespace Rpc {
    /** The Standard Schema interface (`@standard-schema/spec`), which Zod schemas implement. */
    interface StandardSchemaV1<Input = unknown, Output = Input> {
      readonly "~standard": {
        readonly version: 1;
        readonly vendor: string;
        readonly validate: (
          value: unknown,
          options?: { readonly libraryOptions?: Record<string, unknown> | undefined } | undefined,
        ) => StandardResult<Output> | Promise<StandardResult<Output>>;
        readonly types?: { readonly input: Input; readonly output: Output } | undefined;
      };
    }
    type StandardResult<Output> =
      | { readonly value: Output; readonly issues?: undefined }
      | { readonly issues: ReadonlyArray<{ readonly message: string; readonly path?: ReadonlyArray<PropertyKey | { readonly key: PropertyKey }> | undefined }> };
    /** Effect's `JsonSchema.JsonSchema`: a JSON Schema document. */
    type JsonSchema = { readonly [key: string]: unknown };
    type PortableValueSchema = StandardSchemaV1<unknown, unknown> | JsonSchema;
    type EventDataObject = Readonly<Record<string, unknown>>;
    type PortableEventValueSchema = StandardSchemaV1<unknown, EventDataObject> | (JsonSchema & { readonly type: "object" });
    interface PortableMethod {
      readonly input: PortableValueSchema;
      readonly output: PortableValueSchema;
      readonly errors?: ErrorMap;
    }
    interface PortableEventDefinition {
      readonly schema: PortableEventValueSchema;
    }
    interface PortableDefinition {
      readonly id: string;
      readonly methods: Readonly<Record<string, PortableMethod>> & { readonly events?: never };
      readonly events: Readonly<Record<string, PortableEventDefinition>>;
    }
    function define<const D extends PortableDefinition>(definition: D): D;

    type Input<S> = S extends StandardSchemaV1 ? NonNullable<S["~standard"]["types"]>["input"] : unknown;
    type Output<S> = S extends StandardSchemaV1 ? NonNullable<S["~standard"]["types"]>["output"] : unknown;
    type HandlerOutput<S> = Input<S>;
    type EventInputData<S> = S extends JsonSchema ? EventDataObject : HandlerOutput<S>;
    type EventData<S> = S extends JsonSchema ? EventDataObject : Output<S>;
    type EventInput<D extends PortableDefinition> = {
      [Name in keyof D["events"] & string]: [name: Name, data: EventInputData<D["events"][Name]["schema"]>];
    }[keyof D["events"] & string];

    type ErrorMap = Readonly<Record<string, PortableValueSchema>> & { readonly [Name in `rpc.${string}`]?: never };
    type MethodErrors<M extends PortableMethod> = M extends { readonly errors: infer Errors extends ErrorMap } ? Errors : never;
    type ErrorName<M extends PortableMethod> = M extends { readonly errors: infer Errors extends ErrorMap } ? Exclude<keyof Errors & string, `rpc.${string}`> : never;
    type ErrorSchema<M extends PortableMethod, Name extends ErrorName<M>> = MethodErrors<M>[Name];
    type Simplify<A> = { readonly [K in keyof A]: A[K] };
    type ErrorData<Data> = unknown extends Data ? { readonly data: Data } : undefined extends Data ? { readonly data?: Data } : { readonly data: Data };
    type ErrorDataArguments<Data> = unknown extends Data ? [data: Data] : undefined extends Data ? [data?: Data] : [data: Data];
    /** 2.5.1 also brands this value with a private symbol, so a handler error comes only from the context's factory. */
    type HandlerErrorFor<M extends PortableMethod, Name extends ErrorName<M>> = Simplify<
      { readonly type: Name; readonly message: string } & ErrorData<HandlerOutput<ErrorSchema<M, Name>>>
    >;
    type HandlerError<M extends PortableMethod> = { readonly [Name in ErrorName<M>]: HandlerErrorFor<M, Name> }[ErrorName<M>];
    type ErrorFactory<M extends PortableMethod> = <Name extends ErrorName<M>>(
      type: Name,
      message: string,
      ...data: ErrorDataArguments<HandlerOutput<ErrorSchema<M, Name>>>
    ) => HandlerErrorFor<M, Name>;
  }
}

declare module "@opencode/plugin" {
  import type { Rpc } from "@opencode/plugin/rpc";

  export namespace Plugin {
    interface Registration {
      readonly dispose: () => Promise<void>;
    }
    interface ModelHookOptions {
      /** Limits the hook to one provider. Unscoped hooks apply to every provider. */
      readonly providerID?: string;
    }
    type Hooks<Spec> = <Name extends keyof Spec>(name: Name, callback: (input: Spec[Name]) => Promise<void> | void) => Promise<Registration>;
    type ModelHooks<Spec> = <Name extends keyof Spec>(
      name: Name,
      callback: (input: Spec[Name]) => Promise<void> | void,
      options?: Spec[Name] extends { readonly model: unknown } ? ModelHookOptions : never,
    ) => Promise<Registration>;
    type Transform<Input> = (callback: (input: Input) => void) => Promise<Registration>;

    interface App {
      readonly name: string;
      readonly version: string;
      readonly channel: string;
    }
    interface Location {
      readonly directory: string;
      readonly workspaceID?: string;
      readonly project: { readonly id: string; readonly directory: string; readonly canonical: string };
    }
    interface ModelRef {
      readonly id: string;
      readonly providerID: string;
      readonly variant?: string;
    }

    interface SystemPart {
      readonly type: "text";
      readonly text: string;
      readonly cache?: unknown;
      readonly metadata?: Readonly<Record<string, unknown>>;
    }
    /** `@opencode/ai`'s `TextPart`. Its `cache` and `native` fields are left out. */
    interface TextPart {
      readonly type: "text";
      readonly text: string;
    }
    /** The other parts of `@opencode/ai`'s messages, of which only the type is declared. */
    interface OtherPart {
      readonly type: "media" | "tool-call" | "tool-result" | "reasoning" | "compaction" | "effort";
    }
    /**
     * A model message as hooks see it. Only the ID, the role, the parts, a text part's text and the stored metadata are
     * declared. A prompt's message has the `messageID` of its `prompt` event.
     */
    interface SessionRequestMessage {
      readonly id?: string;
      readonly role: "system" | "user" | "assistant" | "tool";
      readonly content: ReadonlyArray<TextPart | OtherPart>;
      readonly metadata?: Record<string, unknown>;
    }
    interface SessionPrompt {
      readonly sessionID: string;
      readonly messageID: string;
      prompt: { text: string };
      metadata?: Record<string, unknown>;
      delivery: "steer" | "queue";
    }
    interface SessionRequest {
      readonly sessionID: string;
      readonly model: ModelRef;
      system: Array<SystemPart>;
      messages: Array<SessionRequestMessage>;
      options: Record<string, unknown>;
    }
    interface SessionContext extends SessionRequest {
      readonly agent: string;
      tools: Record<string, { description: string; input: Rpc.JsonSchema }>;
    }
    interface SessionTitle extends SessionRequest {
      /** Set to use this title and skip the model request. */
      result?: string;
    }
    type SessionRequestKind = "primary" | "compaction" | "title" | "generate";
    interface SessionHttpRequest {
      readonly sessionID: string;
      readonly agent: string;
      readonly model: ModelRef;
      readonly kind: SessionRequestKind;
      request: Request;
      response?: Response;
    }
    interface SessionHooks {
      readonly prompt: SessionPrompt;
      readonly context: SessionContext;
      /** Upstream's event also has a `result`, which the plugin does not use. */
      readonly compaction: SessionContext;
      readonly generate: SessionContext;
      readonly title: SessionTitle;
      readonly "http.request": SessionHttpRequest;
    }
    /** The session fields the plan reads. `location` is the session's working folder (`@opencode/schema`'s `Session.Info`). */
    interface SessionInfo {
      id: string;
      parentID?: string;
      title?: string;
      location: { directory: string; workspaceID?: string };
    }

    type ToolValueSchema = Rpc.StandardSchemaV1<any, any> | Rpc.JsonSchema;
    type ToolInputValue<S> = 0 extends 1 & S ? any : S extends Rpc.StandardSchemaV1<any, infer A> ? A : unknown;
    /** The result of a tool with no output schema, which has no `output`. */
    interface ToolResult {
      readonly content?: string | ReadonlyArray<{ readonly type: "text"; readonly text: string } | { readonly type: "file"; readonly uri: string; readonly mime: string; readonly name?: string }>;
      readonly metadata?: Readonly<Record<string, any>>;
    }
    interface ToolContext {
      readonly sessionID: string;
      readonly agent: string;
      readonly messageID: string;
      readonly id: string;
      /** True when the tool is invoked from inside Code Mode. */
      readonly codemode?: boolean;
      /** Set when an automation's code makes the call. */
      readonly automation?: { readonly id: string };
      readonly signal: AbortSignal;
      readonly progress: (update: Readonly<Record<string, any>>) => Promise<void>;
    }
    interface ToolInfo<Input extends ToolValueSchema = ToolValueSchema> {
      readonly name: string;
      readonly input: Input;
      readonly description: string;
      /** `codemode: false` offers the tool only as a direct tool, never inside Code Mode. Its object form is left out. */
      readonly options?: { readonly namespace?: string; readonly permission?: string; readonly codemode?: boolean };
      readonly execute: (input: ToolInputValue<Input>, context: ToolContext) => Promise<ToolResult>;
    }
    /** A registered tool as the editor lists it. Its `execute` is left out, because the plugin never runs another tool. */
    interface ListedTool {
      readonly id: string;
      readonly name: string;
      readonly description: string;
      readonly input: unknown;
    }
    interface ToolEditor {
      list(): readonly ListedTool[];
      get(id: string): ListedTool | undefined;
      namespace(namespace: { readonly name: string; readonly description: string }): void;
      add<Input extends ToolValueSchema>(tool: ToolInfo<Input>): void;
      /** Updates an existing tool. Missing IDs are ignored. */
      update(id: string, update: (tool: { name: string; description: string }) => void): void;
      remove(id: string): void;
    }
    interface ToolCallEvent {
      readonly info?: Omit<ListedTool, "id">;
      readonly codemode: boolean;
      readonly sessionID: string;
      readonly agent: string;
      readonly messageID: string;
      readonly id: string;
    }
    interface ToolHooks {
      readonly "execute.before": ToolCallEvent & { tool: string; input: unknown };
      readonly "execute.after": ToolCallEvent & { readonly tool: string; readonly input: unknown } & (
          | { readonly status: "completed"; result: ToolResult }
          | { readonly status: "error"; error: { readonly message: string } }
        );
    }

    /** The model fields the plan reads and edits. */
    interface ModelInfo {
      id: string;
      providerID: string;
      name: string;
      enabled: boolean;
      limit: { context: number; input?: number; output: number };
    }
    interface ModelEditor {
      list(providerID?: string): readonly ModelInfo[];
      get(providerID: string, modelID: string): ModelInfo | undefined;
      update(providerID: string, modelID: string, update: (model: ModelInfo) => void): void;
      remove(providerID: string, modelID: string): void;
    }

    interface PermissionAssert {
      readonly sessionID: string;
      readonly agent?: string;
      readonly action: string;
      readonly resources: readonly string[];
      /** What "Allow always" saves. */
      readonly save?: readonly string[];
      readonly metadata?: Readonly<Record<string, unknown>>;
      readonly source?: { readonly type: "tool"; readonly messageID: string; readonly id: string };
    }

    interface PermissionEvaluation {
      readonly sessionID: string;
      readonly agent?: string;
      readonly action: string;
      readonly resources: readonly string[];
      readonly metadata?: Readonly<Record<string, unknown>>;
      /** The call that asks. A call inside a script names the script's. */
      readonly source?: PermissionAssert["source"];
      effect: "allow" | "ask" | "deny";
    }

    interface ShellCreateBefore {
      command: string;
      cwd: string;
      timeout: number;
      shell: string;
      env: Record<string, string | undefined>;
    }

    interface RpcCallContext<M extends Rpc.PortableMethod> {
      readonly signal: AbortSignal;
      readonly error: Rpc.ErrorFactory<M>;
    }
    type RpcHandlers<D extends Rpc.PortableDefinition> = {
      readonly [Name in keyof D["methods"]]: (
        input: Rpc.Output<D["methods"][Name]["input"]>,
        context: RpcCallContext<D["methods"][Name]>,
      ) => Promise<Rpc.HandlerOutput<D["methods"][Name]["output"]> | Rpc.HandlerError<D["methods"][Name]>>;
    };
    interface RpcRegistration<D extends Rpc.PortableDefinition> extends Registration {
      readonly events: { readonly emit: (...args: Rpc.EventInput<D>) => Promise<void> };
    }

    /** `@opencode/client`'s `SessionExecutionInterrupted` event. */
    interface SessionExecutionInterrupted {
      id: string;
      created: number;
      metadata?: { [x: string]: any };
      type: "session.execution.interrupted";
      durable: { aggregateID: string; seq: number; version: 1 };
      location?: { directory: string; workspaceID?: string };
      data: { sessionID: string; reason: "user" | "shutdown" | "superseded" | "inactivity" };
    }
    /** `@opencode/client`'s `SessionExecutionFailed` event: the run ended with an error, after any retries. */
    interface SessionExecutionFailed extends Omit<SessionExecutionInterrupted, "type" | "data"> {
      type: "session.execution.failed";
      data: { sessionID: string; error: { type: string; message: string; status?: number } };
    }
    /** `@opencode/client`'s `SessionExecutionSucceeded` event: the run ended normally. */
    interface SessionExecutionSucceeded extends Omit<SessionExecutionInterrupted, "type" | "data"> {
      type: "session.execution.succeeded";
      data: { sessionID: string };
    }
    /** `@opencode/client`'s `SessionRetryScheduled` event: the failed model request is sent again at `at`. */
    interface SessionRetryScheduled extends Omit<SessionExecutionInterrupted, "type" | "data"> {
      type: "session.retry.scheduled";
      data: { sessionID: string; assistantMessageID: string; attempt: number; at: number; error: { type: string; message: string; status?: number } };
    }
    /** `@opencode/client`'s `SessionInboxDelivered` event: a prompt that waited in the inbox has reached the agent. */
    interface SessionInboxDelivered extends Omit<SessionExecutionInterrupted, "type" | "data"> {
      type: "session.inbox.delivered";
      data: { sessionID: string; inboxID: string };
    }
    /** `@opencode/client`'s `SessionInboxCancelled` event: the person took a waiting prompt back. */
    interface SessionInboxCancelled extends Omit<SessionInboxDelivered, "type"> {
      type: "session.inbox.cancelled";
    }
    /** `@opencode/client`'s `OpenCodeEvent` union, of which only the events the plugin reads are declared. */
    type OpenCodeEvent = SessionExecutionInterrupted | SessionExecutionFailed | SessionExecutionSucceeded | SessionRetryScheduled | SessionInboxDelivered | SessionInboxCancelled;
    /** `@opencode/client`'s `SubscribeOptions`. */
    interface SubscribeOptions<Type extends string = string> {
      readonly types?: ReadonlyArray<Type>;
      readonly signal?: AbortSignal;
      /** Reports transport activity on the shared stream, including keepalive frames that carry no event. */
      readonly onActivity?: () => void;
    }
    /** `@opencode/client`'s `SelectedEvent`: the members of the union whose type is one of `Type`. */
    type SelectedEvent<A extends { readonly type: string }, Type extends string> = A extends unknown
      ? [Extract<Type, A["type"]>] extends [never]
        ? never
        : A
      : never;
    interface EventDomain {
      readonly subscribe: <Type extends OpenCodeEvent["type"] = OpenCodeEvent["type"]>(
        options?: SubscribeOptions<Type>,
      ) => AsyncIterable<SelectedEvent<OpenCodeEvent, Type>>;
    }

    interface Context {
      readonly app: App;
      readonly location: Location;
      readonly options: Readonly<Record<string, any>>;
      readonly event: EventDomain;
      readonly session: {
        readonly hook: ModelHooks<SessionHooks>;
        readonly get: (input: { readonly sessionID: string }) => Promise<SessionInfo>;
      };
      readonly tool: {
        readonly transform: Transform<ToolEditor>;
        readonly hook: Hooks<ToolHooks>;
      };
      readonly model: {
        readonly transform: Transform<ModelEditor>;
        readonly reload: () => Promise<void>;
      };
      readonly shell: { readonly hook: Hooks<{ readonly "create.before": ShellCreateBefore }> };
      readonly permission: {
        /** Runs after the rules and the saved answers are read, and can change their effect. */
        readonly hook: Hooks<{ readonly evaluate: PermissionEvaluation }>;
        /**
         * Checks the session's permission rules, and asks the person when they say so. It rejects when the call must not
         * run. The error of a plain refusal ends the agent's step, so it must be thrown on.
         */
        readonly assert: (input: PermissionAssert) => Promise<void>;
      };
      readonly rpc: {
        readonly register: <const D extends Rpc.PortableDefinition>(definition: D, handlers: RpcHandlers<NoInfer<D>>) => Promise<RpcRegistration<D>>;
      };
    }
    type Cleanup = () => Promise<void> | void;
    interface Plugin {
      readonly id: string;
      readonly setup: (context: Context) => Promise<Cleanup | void> | Cleanup | void;
    }
    function define(plugin: Plugin): Plugin;
  }
}

declare module "@opencode/plugin/tui" {
  import type { CliRenderer, KeyEvent, Renderable } from "@opentui/core";
  import type { JSX } from "@opentui/solid";
  import type { Rpc } from "@opencode/plugin/rpc";

  export namespace Plugin {
    type Route =
      | { readonly type: "home" }
      | { readonly type: "session"; readonly sessionID: string }
      | { readonly type: "plugin"; readonly id: string; readonly name: string; readonly data?: Record<string, any> };
    type Destination = Route | Omit<Extract<Route, { readonly type: "plugin" }>, "id">;
    interface Page {
      readonly name: string;
      readonly render: (input: { readonly data?: Record<string, any> }) => JSX.Element;
    }
    type PromptFooterInput = { readonly sessionID?: string; readonly mode: "normal" | "shell"; readonly showDetails: boolean };
    interface SlotMap {
      readonly app: Readonly<Record<string, never>>;
      readonly "home.footer": Readonly<Record<string, never>>;
      readonly "home.footer.status": Readonly<Record<string, never>>;
      readonly "prompt.footer": PromptFooterInput;
      readonly "prompt.footer.status": PromptFooterInput;
      readonly "session.composer.top": { readonly sessionID: string };
    }
    type SlotPath = keyof SlotMap;
    type SlotClaim<Path extends SlotPath = SlotPath> = Path extends SlotPath
      ? { readonly render: (input: SlotMap[Path]) => JSX.Element } & (
          | { readonly prepend: Path; readonly append?: never; readonly before?: never; readonly after?: never; readonly replace?: never }
          | { readonly append: Path; readonly prepend?: never; readonly before?: never; readonly after?: never; readonly replace?: never }
          | { readonly before: Path; readonly prepend?: never; readonly append?: never; readonly after?: never; readonly replace?: never }
          | { readonly after: Path; readonly prepend?: never; readonly append?: never; readonly before?: never; readonly replace?: never }
          | { readonly replace: Path; readonly prepend?: never; readonly append?: never; readonly before?: never; readonly after?: never }
        )
      : never;
    type ToastVariant = "info" | "success" | "warning" | "error";
    interface ToastOptions {
      readonly title?: string;
      readonly message: string;
      readonly variant?: ToastVariant;
      readonly duration?: number;
      readonly sessionID?: string;
    }
    type DialogSize = "medium" | "large" | "xlarge";
    interface DialogPromptOptions {
      readonly title: string;
      readonly description?: string;
      readonly placeholder?: string;
      readonly value?: string;
    }
    interface DialogSelectOption<Value> {
      readonly title: string;
      readonly value: Value;
      readonly description?: string;
      readonly footer?: string;
      readonly category?: string;
      readonly disabled?: boolean;
    }
    interface DialogSelectOptions<Value> {
      readonly title: string;
      readonly placeholder?: string;
      readonly options: readonly DialogSelectOption<Value>[];
      readonly current?: Value;
    }
    interface Dialog {
      show(render: () => JSX.Element, onClose?: () => void): void;
      set(options: { readonly size?: DialogSize; readonly centered?: boolean }): void;
      clear(): void;
      alert(options: { readonly title: string; readonly message: string }): Promise<void>;
      confirm(options: {
        readonly title: string;
        readonly message: string;
        readonly label?: { readonly confirm?: string; readonly cancel?: string };
      }): Promise<boolean | undefined>;
      prompt(options: DialogPromptOptions): Promise<string | undefined>;
      select<Value>(options: DialogSelectOptions<Value>): Promise<Value | undefined>;
    }
    interface KeymapCommand {
      readonly id?: string;
      readonly title?: string;
      readonly description?: string;
      readonly group?: string;
      readonly enabled?: boolean | (() => boolean);
      readonly bind?: false | string;
      readonly palette?: true;
      readonly slash?: { readonly name: string; readonly aliases?: string[]; readonly arguments?: true };
      readonly suggested?: boolean | (() => boolean);
      /** Return false to continue. */
      readonly run: (input?: string, event?: KeyEvent) => void | false | Promise<void>;
    }
    interface KeymapLayer {
      readonly mode?: string;
      readonly enabled?: boolean | (() => boolean);
      readonly target?: () => Renderable | null | undefined;
      readonly priority?: number;
      readonly commands?: readonly KeymapCommand[];
      readonly bindings?: readonly string[];
    }
    type RpcEventPayload<D extends Rpc.PortableDefinition, Name extends keyof D["events"] & string = keyof D["events"] & string> = {
      /** `location` is the instance that emitted the event, seen in a run of 2.5.1. */
      [K in Name]: { type: `rpc.${D["id"]}.${K}`; location?: { directory: string; workspaceID?: string }; data: Rpc.EventData<D["events"][K]["schema"]> };
    }[Name];
    type RpcArguments<Input, Options> = unknown extends Input
      ? [input: Input, options?: Options]
      : undefined extends Input
        ? [input?: Input, options?: Options]
        : [input: Input, options?: Options];
    interface RpcCallOptions {
      readonly signal?: AbortSignal;
      readonly headers?: RequestInit["headers"];
      readonly onActivity?: () => void;
      readonly location?: { readonly directory?: string | undefined } | undefined;
    }
    type RpcClient<D extends Rpc.PortableDefinition, Options = RpcCallOptions> = {
      readonly [Name in keyof D["methods"]]: (
        ...args: RpcArguments<Rpc.Input<D["methods"][Name]["input"]>, Options>
      ) => Promise<Rpc.Output<D["methods"][Name]["output"]>>;
    } & {
      readonly events: {
        readonly subscribe: <Name extends keyof D["events"] & string>(
          name: Name,
          options?: { readonly signal?: AbortSignal },
        ) => AsyncIterable<RpcEventPayload<D, Name>>;
        readonly on: <Name extends keyof D["events"] & string>(
          name: Name,
          handler: (event: RpcEventPayload<D, Name>) => Promise<void> | void,
          options?: { readonly signal?: AbortSignal },
        ) => () => void;
      };
    };
    /** `@opencode/theme`'s resolved theme, which no installed package declares. */
    type ResolvedTheme = Readonly<Record<string, any>>;
    interface Context {
      readonly options: Readonly<Record<string, any>>;
      readonly location: { readonly directory: string; readonly workspaceID?: string } | undefined;
      readonly app: { readonly version: string; readonly channel: string };
      readonly renderer: CliRenderer;
      readonly data: {
        /** The folder the client started in, whatever session is on screen. */
        readonly location: { default(): { readonly directory: string } };
        readonly session: {
          status(sessionID: string): "idle" | "running";
          get(sessionID: string): { readonly time: { readonly busy?: number; readonly idle?: number } } | undefined;
        };
      };
      readonly client: { readonly rpc: <D extends Rpc.PortableDefinition>(definition: D) => RpcClient<D> };
      readonly theme: ResolvedTheme;
      readonly keymap: {
        layer(factory: () => KeymapLayer): void;
        /** OpenCode's input modes. The host pushes "modal" while its dialog stack holds a dialog. */
        readonly mode: { current(): string; push(mode: string): () => void };
      };
      readonly ui: {
        readonly dialog: Dialog;
        readonly toast: { show(options: ToastOptions): void };
        readonly router: {
          register(page: Page): () => void;
          navigate(destination: Destination): void;
          current(): Route;
        };
        readonly model: {
          current(): { readonly providerID: string; readonly modelID: string; readonly variant?: string } | undefined;
        };
        readonly slot: (claim: SlotClaim) => () => void;
      };
    }
    type Cleanup = () => Promise<void> | void;
    interface Definition {
      readonly id: string;
      readonly setup: (context: Context) => Promise<Cleanup | void> | Cleanup | void;
    }
    function define(plugin: Definition): Definition;
  }
}
