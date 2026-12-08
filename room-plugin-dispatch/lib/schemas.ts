import { z } from "zod";

export const slipKind = z.enum(["input", "done", "error", "info"]);
export const placement = z.enum(["bottom-right", "top-center", "bottom-center"]);
export type SlipKind = z.infer<typeof slipKind>;
export type Placement = z.infer<typeof placement>;

export const referenceId = z.string().min(1).max(128).regex(/^[\w-]+$/);
const slipId = z.string().regex(/^dsp_[a-z0-9]+_[a-f0-9]{16}$/);
const deskSerial = z.string().regex(/^D-\d{3,16}$/);
export const timestamp = z.number().int().nonnegative();
const title = z.string().trim().min(1).max(120);
const body = z.string().trim().max(400);
const source = z.string().trim().min(1).max(48);
const dedupeKey = z.string().trim().min(1).max(200);

export const dispatchSlip = z.strictObject({
  id: slipId,
  serial: deskSerial,
  kind: slipKind,
  title,
  body,
  source,
  threadId: referenceId.nullable(),
  threadTitle: title.nullable(),
  projectId: referenceId.nullable(),
  projectName: title.nullable(),
  dedupeKey: z.string().min(1).max(300).nullable(),
  createdAt: timestamp,
  snoozedUntil: timestamp.nullable(),
  acknowledgedAt: timestamp.nullable(),
  sticky: z.boolean().default(true),
});
export type DispatchSlip = z.infer<typeof dispatchSlip>;

export const sendInput = z.strictObject({
  title,
  body: body.optional(),
  kind: slipKind.optional(),
  source: source.optional(),
  threadId: referenceId.optional(),
  projectId: referenceId.optional(),
  sticky: z.boolean().optional(),
  dedupeKey: dedupeKey.optional(),
});
export const toolInput = sendInput.pick({ title: true, body: true, kind: true, source: true, threadId: true });
export const ackInput = z.strictObject({ id: z.union([slipId, deskSerial]).optional(), all: z.boolean().optional() })
  .refine(({ id, all }) => Boolean(id) !== (all === true), "Choose one slip or all slips.");
export const snoozeInput = z.strictObject({ id: slipId, minutes: z.number().int().min(1).max(1440) });
export const watchInput = z.strictObject({ threadId: referenceId, watch: z.boolean() });
export const muteInput = z.strictObject({ minutes: z.number().int().min(0).max(1440) });

export const dispatchState = z.strictObject({
  active: z.array(dispatchSlip),
  snoozedCount: z.number().int().nonnegative(),
  history: z.array(dispatchSlip),
  watchedThreads: z.array(referenceId),
  mutedUntil: timestamp.nullable(),
  now: timestamp,
});
export type DispatchState = z.infer<typeof dispatchState>;

export const changedTopic = "dispatch-changed";
