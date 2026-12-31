import type { ServerConfig } from "../types/index.ts";
import express from "express";

import { authenticate } from "../middleware/auth.ts";
import {
  listContacts,
  addContact,
  disconnectContact,
  deleteContact,
  connectContact,
} from "../controllers/contacts.ts";

export const contactRouter = (config: ServerConfig): express.Router => {
  const router = express.Router();
  router.use(authenticate(config, { atHome: true }));
  router.get("/", listContacts(config));
  router.post("/", addContact(config));
  router.put("/:contactUserId", disconnectContact(config));
  router.delete("/:contactUserId", deleteContact(config));

  // Connect does a few things:
  // * creates a contact if it does not exist
  // * requests a connection
  // * accepts a connection request
  router.post("/connect", connectContact(config));

  return router;
};
