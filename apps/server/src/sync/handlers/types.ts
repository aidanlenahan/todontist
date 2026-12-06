import type { CommandType, ParsedArgs } from '@todontist/sync';
import type { CommandContext } from '../context.js';

/** A handler returns the id of the object it created, for temp_id mapping. */
export type Handler<K extends CommandType> = (
  ctx: CommandContext,
  args: ParsedArgs<K>,
) => { id: string } | void;

export type Handlers<K extends CommandType> = { [P in K]: Handler<P> };
