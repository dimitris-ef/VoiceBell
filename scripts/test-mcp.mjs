// Talks to the VoiceBell MCP server like an AI would.
//   node scripts/test-mcp.mjs            -> lists tools + sends a "finished" message
//   node scripts/test-mcp.mjs ask        -> also asks a question and prints your answer
//   node scripts/test-mcp.mjs attach     -> asks you to send a screenshot and shows what the AI gets
//   node scripts/test-mcp.mjs --exe dist/win-unpacked/voicebell.exe
//                                        -> same, through a packaged app ("VoiceBell --mcp")
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const args = process.argv.slice(2);
const exeAt = args.indexOf('--exe');
const exe = exeAt >= 0 ? args.splice(exeAt, 2)[1] : null;
const mode = args[0];

const client = new Client({ name: 'voicebell-test', version: '1.0.0' });
await client.connect(new StdioClientTransport(
  exe ? { command: exe, args: ['--mcp'], env: process.env } : { command: process.execPath, args: ['mcp/server.mjs'], env: process.env },
));
console.log('tools:', (await client.listTools()).tools.map((t) => t.name).join(', '));

let r = await client.callTool({ name: 'notify_user', arguments: { message: 'VoiceBell is connected. This is a test message from the MCP server.', from: 'Claude' } });
console.log('notify_user ->', r.content[0].text);

if (mode === 'ask') {
  r = await client.callTool(
    { name: 'ask_user', arguments: { question: 'Testing questions. Do you like this voice?', options: ['Yes', 'No'], timeout_minutes: 5, from: 'Claude' } },
    undefined,
    { timeout: 10 * 60_000, resetTimeoutOnProgress: true },
  );
  console.log('ask_user ->', r.content[0].text);
}

if (mode === 'attach') {
  r = await client.callTool(
    { name: 'ask_user', arguments: { question: 'Attachment test. From your phone, send me a screenshot or photo, with a short message if you like.', timeout_minutes: 15, from: 'Claude' } },
    undefined,
    { timeout: 20 * 60_000, resetTimeoutOnProgress: true },
  );
  for (const c of r.content) console.log(c.type === 'text' ? `text -> ${c.text}` : `${c.type} -> ${c.mimeType}, ${Math.round(c.data.length * 0.75 / 1024)} KB (the AI can see this)`);
}
await client.close();
