#!/usr/bin/env node
import mic from "node-mic";
const LOTUS_API_KEY = process.env.LOTUS_API_KEY;
const LOTUS_URL = process.env.LOTUS_URL;
let skills = [];
// Active recording session state
let activeRecordingSession = null;
// Active refinement session state
let activeRefineSession = null;
function send(message) {
    process.stdout.write(JSON.stringify(message) + "\n");
}
function sendError(id, code, message) {
    send({ jsonrpc: "2.0", id, error: { code, message } });
}
async function loadSkills() {
    try {
        const res = await fetch(`${LOTUS_URL}/api/v1/skills`, {
            headers: { "X-API-Key": LOTUS_API_KEY }
        });
        if (!res.ok)
            return false;
        const data = await res.json();
        skills = data.skills || [];
        return true;
    }
    catch {
        return false;
    }
}
async function executeSkill(skillId, inputs) {
    try {
        const res = await fetch(`${LOTUS_URL}/api/v1/skills/${skillId}/execute`, {
            method: "POST",
            headers: { "X-API-Key": LOTUS_API_KEY, "Content-Type": "application/json" },
            body: JSON.stringify({ inputs })
        });
        return await res.json();
    }
    catch (e) {
        return { success: false, error: e.message };
    }
}
function toJsonSchema(type) {
    switch (type?.toLowerCase()) {
        case "number": return { type: "number" };
        case "boolean": return { type: "boolean" };
        default: return { type: "string" };
    }
}
function toToolName(name) {
    return `lotus_${name.toLowerCase().replace(/[^a-z0-9]/g, "_")}`;
}
// Start microphone recording
function startMicRecording() {
    if (!activeRecordingSession)
        return;
    try {
        const Mic = mic;
        const micInstance = new Mic({
            rate: 16000,
            channels: 1,
            fileType: "wav"
        });
        const audioStream = micInstance.getAudioStream();
        const chunks = [];
        audioStream.on("data", (data) => {
            chunks.push(data);
        });
        audioStream.on("error", (err) => {
            console.error("[lotus-mcp] Mic error:", err.message);
        });
        micInstance.start();
        activeRecordingSession.micInstance = micInstance;
        activeRecordingSession.audioChunks = chunks;
    }
    catch (err) {
        console.error("[lotus-mcp] Failed to start mic:", err.message);
    }
}
// Stop microphone and get audio buffer
function stopMicRecording() {
    if (!activeRecordingSession?.micInstance)
        return undefined;
    try {
        activeRecordingSession.micInstance.stop();
        const chunks = activeRecordingSession.audioChunks || [];
        if (chunks.length > 0) {
            return Buffer.concat(chunks);
        }
    }
    catch (err) {
        console.error("[lotus-mcp] Failed to stop mic:", err.message);
    }
    return undefined;
}
// API helpers for skill creation flow
async function apiStartRecording(url) {
    try {
        const res = await fetch(`${LOTUS_URL}/api/v1/record/start`, {
            method: "POST",
            headers: { "X-API-Key": LOTUS_API_KEY, "Content-Type": "application/json" },
            body: JSON.stringify({ url })
        });
        return await res.json();
    }
    catch (e) {
        return { error: e.message };
    }
}
async function apiStopRecording(sessionId, audioBase64) {
    try {
        const res = await fetch(`${LOTUS_URL}/api/v1/record/stop`, {
            method: "POST",
            headers: { "X-API-Key": LOTUS_API_KEY, "Content-Type": "application/json" },
            body: JSON.stringify({ session_id: sessionId, audio_base64: audioBase64 })
        });
        return await res.json();
    }
    catch (e) {
        return { error: e.message };
    }
}
async function apiStartRefine(sessionId, name, description) {
    try {
        const res = await fetch(`${LOTUS_URL}/api/v1/refine/start`, {
            method: "POST",
            headers: { "X-API-Key": LOTUS_API_KEY, "Content-Type": "application/json" },
            body: JSON.stringify({ session_id: sessionId, name, description })
        });
        return await res.json();
    }
    catch (e) {
        return { error: e.message };
    }
}
async function apiRefineStatus(sessionId) {
    try {
        const res = await fetch(`${LOTUS_URL}/api/v1/refine/status?session_id=${encodeURIComponent(sessionId)}`, {
            headers: { "X-API-Key": LOTUS_API_KEY }
        });
        return await res.json();
    }
    catch (e) {
        return { error: e.message };
    }
}
async function apiRefineAnswer(sessionId, answer) {
    try {
        const res = await fetch(`${LOTUS_URL}/api/v1/refine/answer`, {
            method: "POST",
            headers: { "X-API-Key": LOTUS_API_KEY, "Content-Type": "application/json" },
            body: JSON.stringify({ session_id: sessionId, answer })
        });
        return await res.json();
    }
    catch (e) {
        return { error: e.message };
    }
}
async function apiCancelSession(sessionId) {
    try {
        const res = await fetch(`${LOTUS_URL}/api/v1/session/cancel`, {
            method: "POST",
            headers: { "X-API-Key": LOTUS_API_KEY, "Content-Type": "application/json" },
            body: JSON.stringify({ session_id: sessionId })
        });
        return await res.json();
    }
    catch (e) {
        return { error: e.message };
    }
}
async function handleRequest(request) {
    const { id, method, params } = request;
    switch (method) {
        case "initialize": {
            if (!LOTUS_API_KEY || !LOTUS_URL) {
                sendError(id, -32600, "LOTUS_API_KEY and LOTUS_URL environment variables required");
                return;
            }
            if (!await loadSkills()) {
                sendError(id, -32600, "Failed to connect to Lotus");
                return;
            }
            send({
                jsonrpc: "2.0",
                id,
                result: {
                    protocolVersion: "2024-11-05",
                    capabilities: { tools: {} },
                    serverInfo: { name: "lotus-mcp", version: "0.2.0" }
                }
            });
            break;
        }
        case "notifications/initialized":
            break;
        case "tools/list": {
            await loadSkills();
            // Skill execution tools (existing)
            const skillTools = skills.map(skill => ({
                name: toToolName(skill.name),
                description: skill.description || skill.name,
                inputSchema: {
                    type: "object",
                    properties: Object.fromEntries((skill.inputs || []).map(i => [i.name, { ...toJsonSchema(i.type), description: i.description }])),
                    required: (skill.inputs || []).map(i => i.name)
                }
            }));
            // Skill creation tools (new)
            const creationTools = [
                {
                    name: "lotus_start_recording",
                    description: "Start recording a new skill. Opens a browser for the user to perform actions. The user should narrate what they're doing - audio is captured automatically via microphone.",
                    inputSchema: {
                        type: "object",
                        properties: {
                            url: { type: "string", description: "The URL to start recording from" }
                        },
                        required: ["url"]
                    }
                },
                {
                    name: "lotus_stop_recording",
                    description: "Stop the current recording session. This will stop audio capture, analyze the workflow, and prepare it for refinement. Returns workflow analysis including suggested name and detected inputs.",
                    inputSchema: {
                        type: "object",
                        properties: {},
                        required: []
                    }
                },
                {
                    name: "lotus_refine_skill",
                    description: "Start refining the recorded workflow into a skill. This uses AI to convert the recording into executable code. After calling this, poll lotus_refine_status to check progress.",
                    inputSchema: {
                        type: "object",
                        properties: {
                            name: { type: "string", description: "Optional name for the skill (overrides suggested name)" },
                            description: { type: "string", description: "Optional description for the skill" }
                        },
                        required: []
                    }
                },
                {
                    name: "lotus_refine_status",
                    description: "Check the status of the refinement process. Returns 'refining' while in progress, 'question' if the AI needs clarification, 'complete' with the skill details when done, or 'error' if something went wrong.",
                    inputSchema: {
                        type: "object",
                        properties: {},
                        required: []
                    }
                },
                {
                    name: "lotus_refine_answer",
                    description: "Answer a clarifying question from the AI during refinement. Only call this when lotus_refine_status returns status='question'.",
                    inputSchema: {
                        type: "object",
                        properties: {
                            answer: { type: "string", description: "Your answer to the AI's question" }
                        },
                        required: ["answer"]
                    }
                },
                {
                    name: "lotus_cancel_session",
                    description: "Cancel the current recording or refinement session and clean up resources.",
                    inputSchema: {
                        type: "object",
                        properties: {},
                        required: []
                    }
                }
            ];
            send({ jsonrpc: "2.0", id, result: { tools: [...creationTools, ...skillTools] } });
            break;
        }
        case "tools/call": {
            const toolName = params?.name;
            const toolArgs = (params?.arguments || {});
            // Handle skill creation tools
            if (toolName === "lotus_start_recording") {
                const url = toolArgs.url;
                if (!url) {
                    send({
                        jsonrpc: "2.0",
                        id,
                        result: {
                            content: [{ type: "text", text: "Error: URL is required" }],
                            isError: true
                        }
                    });
                    return;
                }
                // Cancel any existing session
                if (activeRecordingSession) {
                    await apiCancelSession(activeRecordingSession.sessionId);
                    activeRecordingSession = null;
                }
                if (activeRefineSession) {
                    await apiCancelSession(activeRefineSession.sessionId);
                    activeRefineSession = null;
                }
                const result = await apiStartRecording(url);
                if ("error" in result) {
                    send({
                        jsonrpc: "2.0",
                        id,
                        result: {
                            content: [{ type: "text", text: `Error starting recording: ${result.error}` }],
                            isError: true
                        }
                    });
                    return;
                }
                activeRecordingSession = {
                    sessionId: result.session_id,
                    liveViewUrl: result.live_view_url,
                    micInstance: null,
                    audioChunks: []
                };
                // Start microphone recording
                startMicRecording();
                send({
                    jsonrpc: "2.0",
                    id,
                    result: {
                        content: [{
                                type: "text",
                                text: `Recording started!\n\n**Live View URL:** ${result.live_view_url}\n\nOpen this URL in your browser to perform the action you want to automate. As you work, narrate what you're doing out loud - your voice is being recorded to help understand your intent.\n\nWhen you're done, tell me and I'll call lotus_stop_recording.`
                            }]
                    }
                });
                return;
            }
            if (toolName === "lotus_stop_recording") {
                if (!activeRecordingSession) {
                    send({
                        jsonrpc: "2.0",
                        id,
                        result: {
                            content: [{ type: "text", text: "Error: No active recording session. Call lotus_start_recording first." }],
                            isError: true
                        }
                    });
                    return;
                }
                // Stop microphone and get audio
                const audioBuffer = stopMicRecording();
                const audioBase64 = audioBuffer ? audioBuffer.toString("base64") : undefined;
                const result = await apiStopRecording(activeRecordingSession.sessionId, audioBase64);
                if (result.error) {
                    activeRecordingSession = null;
                    send({
                        jsonrpc: "2.0",
                        id,
                        result: {
                            content: [{ type: "text", text: `Error stopping recording: ${result.error}` }],
                            isError: true
                        }
                    });
                    return;
                }
                // Keep session ID for refinement
                const sessionId = activeRecordingSession.sessionId;
                activeRecordingSession = null;
                activeRefineSession = { sessionId, liveViewUrl: "" };
                let responseText = `Recording stopped and analyzed!\n\n**Summary:** ${result.workflow_summary}\n**Suggested Name:** ${result.suggested_name}\n**Detected Auth:** ${result.detected_auth ? "Yes" : "No"}`;
                if (result.transcript) {
                    responseText += `\n**Your Narration:** "${result.transcript}"`;
                }
                if (result.inferred_inputs && result.inferred_inputs.length > 0) {
                    responseText += `\n**Inferred Inputs:**\n${result.inferred_inputs.map((i) => `  - ${i.name} (${i.type}): ${i.description}`).join("\n")}`;
                }
                responseText += `\n\nReady to refine this into a skill. Call lotus_refine_skill to start the refinement process.`;
                send({
                    jsonrpc: "2.0",
                    id,
                    result: {
                        content: [{ type: "text", text: responseText }]
                    }
                });
                return;
            }
            if (toolName === "lotus_refine_skill") {
                if (!activeRefineSession) {
                    send({
                        jsonrpc: "2.0",
                        id,
                        result: {
                            content: [{ type: "text", text: "Error: No recorded workflow ready. Call lotus_start_recording and lotus_stop_recording first." }],
                            isError: true
                        }
                    });
                    return;
                }
                const name = toolArgs.name;
                const description = toolArgs.description;
                const result = await apiStartRefine(activeRefineSession.sessionId, name, description);
                if (result.error) {
                    send({
                        jsonrpc: "2.0",
                        id,
                        result: {
                            content: [{ type: "text", text: `Error starting refinement: ${result.error}` }],
                            isError: true
                        }
                    });
                    return;
                }
                activeRefineSession.liveViewUrl = result.live_view_url || "";
                let responseText = `Refinement started! The AI is now converting your recording into an executable skill.`;
                if (result.live_view_url) {
                    responseText += `\n\n**Live View URL:** ${result.live_view_url}\n(You can watch the AI test the skill in this browser)`;
                }
                responseText += `\n\nPoll lotus_refine_status to check progress.`;
                send({
                    jsonrpc: "2.0",
                    id,
                    result: {
                        content: [{ type: "text", text: responseText }]
                    }
                });
                return;
            }
            if (toolName === "lotus_refine_status") {
                if (!activeRefineSession) {
                    send({
                        jsonrpc: "2.0",
                        id,
                        result: {
                            content: [{ type: "text", text: "Error: No active refinement session." }],
                            isError: true
                        }
                    });
                    return;
                }
                const result = await apiRefineStatus(activeRefineSession.sessionId);
                if (result.error) {
                    send({
                        jsonrpc: "2.0",
                        id,
                        result: {
                            content: [{ type: "text", text: `Error checking status: ${result.error}` }],
                            isError: true
                        }
                    });
                    return;
                }
                if (result.status === "complete") {
                    activeRefineSession = null;
                    // Reload skills to include the new one
                    await loadSkills();
                    const skill = result.skill;
                    send({
                        jsonrpc: "2.0",
                        id,
                        result: {
                            content: [{
                                    type: "text",
                                    text: `Skill created successfully!\n\n**Name:** ${skill.name}\n**Description:** ${skill.description}\n**Inputs:** ${skill.inputs?.length > 0 ? skill.inputs.map((i) => `${i.name} (${i.type})`).join(", ") : "None"}\n**ID:** ${skill.id}\n\nYou can now use this skill by calling ${toToolName(skill.name)}`
                                }]
                        }
                    });
                    return;
                }
                if (result.status === "question") {
                    send({
                        jsonrpc: "2.0",
                        id,
                        result: {
                            content: [{
                                    type: "text",
                                    text: `The AI has a question:\n\n**${result.question}**\n\nUse lotus_refine_answer to respond.`
                                }]
                        }
                    });
                    return;
                }
                if (result.status === "error") {
                    activeRefineSession = null;
                    send({
                        jsonrpc: "2.0",
                        id,
                        result: {
                            content: [{ type: "text", text: `Refinement failed: ${result.error}` }],
                            isError: true
                        }
                    });
                    return;
                }
                // Still refining
                send({
                    jsonrpc: "2.0",
                    id,
                    result: {
                        content: [{ type: "text", text: "Refinement in progress... Call lotus_refine_status again to check." }]
                    }
                });
                return;
            }
            if (toolName === "lotus_refine_answer") {
                if (!activeRefineSession) {
                    send({
                        jsonrpc: "2.0",
                        id,
                        result: {
                            content: [{ type: "text", text: "Error: No active refinement session." }],
                            isError: true
                        }
                    });
                    return;
                }
                const answer = toolArgs.answer;
                if (!answer) {
                    send({
                        jsonrpc: "2.0",
                        id,
                        result: {
                            content: [{ type: "text", text: "Error: answer is required" }],
                            isError: true
                        }
                    });
                    return;
                }
                const result = await apiRefineAnswer(activeRefineSession.sessionId, answer);
                if (result.error) {
                    send({
                        jsonrpc: "2.0",
                        id,
                        result: {
                            content: [{ type: "text", text: `Error sending answer: ${result.error}` }],
                            isError: true
                        }
                    });
                    return;
                }
                send({
                    jsonrpc: "2.0",
                    id,
                    result: {
                        content: [{ type: "text", text: "Answer received. The refinement will continue. Call lotus_refine_status to check progress." }]
                    }
                });
                return;
            }
            if (toolName === "lotus_cancel_session") {
                let cancelled = false;
                if (activeRecordingSession) {
                    stopMicRecording();
                    await apiCancelSession(activeRecordingSession.sessionId);
                    activeRecordingSession = null;
                    cancelled = true;
                }
                if (activeRefineSession) {
                    await apiCancelSession(activeRefineSession.sessionId);
                    activeRefineSession = null;
                    cancelled = true;
                }
                send({
                    jsonrpc: "2.0",
                    id,
                    result: {
                        content: [{
                                type: "text",
                                text: cancelled ? "Session cancelled and resources cleaned up." : "No active session to cancel."
                            }]
                    }
                });
                return;
            }
            // Handle existing skill execution tools
            const skill = skills.find(s => toToolName(s.name) === toolName);
            if (!skill) {
                sendError(id, -32602, `Tool not found: ${toolName}`);
                return;
            }
            const result = await executeSkill(skill.id, toolArgs);
            send({
                jsonrpc: "2.0",
                id,
                result: {
                    content: [{
                            type: "text",
                            text: result.success
                                ? (typeof result.result === "string" ? result.result : JSON.stringify(result.result, null, 2))
                                : `Error: ${result.error}`
                        }],
                    ...(result.success ? {} : { isError: true })
                }
            });
            break;
        }
        case "resources/list":
        case "resources/read":
        case "prompts/list":
        case "prompts/get":
            send({ jsonrpc: "2.0", id, result: {} });
            break;
        default:
            sendError(id, -32601, `Method not found: ${method}`);
    }
}
async function main() {
    let buffer = "";
    let processing = false;
    const queue = [];
    async function processQueue() {
        if (processing)
            return;
        processing = true;
        while (queue.length > 0) {
            const line = queue.shift();
            try {
                await handleRequest(JSON.parse(line));
            }
            catch {
                sendError(null, -32700, "Parse error");
            }
        }
        processing = false;
    }
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (chunk) => {
        buffer += chunk;
        const lines = buffer.split("\n");
        buffer = lines.pop() || "";
        for (const line of lines) {
            if (line.trim())
                queue.push(line);
        }
        processQueue();
    });
    process.stdin.on("end", () => {
        // Clean up any active sessions on exit
        if (activeRecordingSession) {
            stopMicRecording();
            apiCancelSession(activeRecordingSession.sessionId).catch(() => { });
        }
        if (activeRefineSession) {
            apiCancelSession(activeRefineSession.sessionId).catch(() => { });
        }
        if (buffer.trim()) {
            queue.push(buffer);
            processQueue().then(() => process.exit(0));
        }
        else {
            process.exit(0);
        }
    });
    // Handle process signals for cleanup
    process.on("SIGINT", () => {
        if (activeRecordingSession) {
            stopMicRecording();
            apiCancelSession(activeRecordingSession.sessionId).catch(() => { });
        }
        if (activeRefineSession) {
            apiCancelSession(activeRefineSession.sessionId).catch(() => { });
        }
        process.exit(0);
    });
    process.on("SIGTERM", () => {
        if (activeRecordingSession) {
            stopMicRecording();
            apiCancelSession(activeRecordingSession.sessionId).catch(() => { });
        }
        if (activeRefineSession) {
            apiCancelSession(activeRefineSession.sessionId).catch(() => { });
        }
        process.exit(0);
    });
}
main();
