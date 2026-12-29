import { integer, pgTable } from "drizzle-orm/pg-core";

export const widget = pgTable("widget", {
  id: integer("id").primaryKey(),
});

export const gadget = pgTable("gadget", {
  id: integer("id").primaryKey(),
});
