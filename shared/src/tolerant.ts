import { z } from "zod";

/** The keys whose type is one string literal, such as the `type` of a card. */
type Tag<T> = { [K in keyof T]-?: T[K] extends string ? (string extends T[K] ? never : [T[K]] extends [Both<T[K]>] ? K : never) : never }[keyof T];
type Both<U> = (U extends unknown ? (x: U) => void : never) extends (x: infer I) => void ? I : never;
type UnknownKind = Record<string, "unknown">;

/**
 * What a client reads where the service sends a `T` (PA-423). A value of a closed list can also be "unknown", and so can
 * the kind of an object that has kinds, which then holds nothing else. A list holds no object of an unknown kind.
 */
export type Tolerant<T> = T extends string
  ? string extends T
    ? T
    : T | "unknown"
  : T extends readonly (infer U)[]
    ? Exclude<Tolerant<U>, UnknownKind>[]
    : T extends object
      ? { [K in keyof T]: K extends Tag<T> ? T[K] : Tolerant<T[K]> } | ([Tag<T>] extends [never] ? never : { [K in Tag<T>]: "unknown" })
      : T;

const cache = new WeakMap<z.ZodType, z.ZodType>();

/**
 * The client's reader of a reply schema, for a service of a later release (PA-423). The service and its tests keep the
 * schema itself, which is strict. A schema this does not know how to read is refused at once, so no closed list gets by.
 */
export function tolerant<T>(schema: z.ZodType<T>): z.ZodType<Tolerant<T>> {
  let open = cache.get(schema);
  if (!open) cache.set(schema, (open = build(schema)));
  return open as z.ZodType<Tolerant<T>>;
}

const unknown = z.string().transform(() => "unknown");

function build(s: z.ZodType): z.ZodType {
  const of = (inner: unknown) => tolerant(inner as z.ZodType);
  if (s instanceof z.ZodEnum || s instanceof z.ZodLiteral) return z.union([s, unknown]);
  if (s instanceof z.ZodNullable) return of(s.unwrap()).nullable();
  if (s instanceof z.ZodOptional) return of(s.unwrap()).optional();
  if (s instanceof z.ZodDefault) return of(s.unwrap()).default(s.def.defaultValue);
  if (s instanceof z.ZodRecord) return z.record(z.string(), of(s.valueType));
  if (s instanceof z.ZodObject) return z.object(Object.fromEntries(Object.entries(s.shape).map(([k, v]) => [k, of(v)])));
  if (s instanceof z.ZodArray) {
    const list = z.array(of(s.element)).check(...((s.def.checks ?? []) as z.core.$ZodCheck<unknown[]>[]));
    if (!(s.element instanceof z.ZodDiscriminatedUnion)) return list;
    const tag = s.element.def.discriminator;
    return list.transform((all) => all.filter((x) => (x as Record<string, unknown>)[tag] !== "unknown"));
  }
  if (s instanceof z.ZodDiscriminatedUnion) {
    const tag = s.def.discriminator;
    const options = s.options as z.ZodObject[];
    const kinds = new Set(options.flatMap((o) => [...(o.shape[tag] as z.ZodLiteral).values] as unknown[]));
    // Each option keeps its own kind strict, so an object of a known kind is read as that kind and as no other.
    const known = z.discriminatedUnion(tag, options.map((o) => (of(o) as z.ZodObject).extend({ [tag]: o.shape[tag]! })) as [z.ZodObject, ...z.ZodObject[]]);
    const later = z.looseObject({ [tag]: z.string().refine((v) => !kinds.has(v)) }).transform(() => ({ [tag]: "unknown" }));
    // A tag of true and false has no further kind.
    return kinds.has(true) ? known : z.union([known, later]);
  }
  // Values of several simple types. One of a further type is shown as its JSON text.
  if (s instanceof z.ZodUnion) return z.union([...s.options.map(of), z.json().transform((v) => JSON.stringify(v))]);
  if (["string", "number", "boolean", "null", "unknown"].includes(s.def.type)) return s;
  throw new Error(`A reply schema of the type ${s.def.type} has no tolerant reader.`);
}
