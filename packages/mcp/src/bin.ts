#!/usr/bin/env node
import { startStdioMcpServer } from "./server.js";

const projectRoot = process.env.DEVRELAY_PROJECT_ROOT ?? process.cwd();
startStdioMcpServer(projectRoot);
