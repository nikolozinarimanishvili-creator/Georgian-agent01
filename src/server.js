import 'dotenv/config';
import express from 'express';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import twilio from 'twilio';
import { GoogleGenAI, Modality } from '@google/genai';

const required = ['GEMINI_API_KEY'];
const missing = required.filter((key) => !process.env[key]);
if (missing.length) throw new Error(`Missing required environment variables: ${missing.join(', ')}`);

const app = express();
app.use(express.urlencoded({ extended: false }));
app.use(express.json());
const server = http.createServer(app);
const wss = new WebSocketServer({ noServer: true });
const browserWss = new WebSocketServer({ noServer: true });
const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY, httpOptions: { apiVersion: 'v1beta' } });
const port = Number(process.env.PORT || 3000);
const baseUrl = new URL(process.env.PUBLIC_BASE_URL || process.env.RENDER_EXTERNAL_URL || `http://localhost:${port}`);
const wsUrl = `${baseUrl.protocol === 'https:' ? 'wss:' : 'ws:'}//${baseUrl.host}/media`;
const appDir = path.dirname(fileURLToPath(import.meta.url));
const browserOrigins = (process.env.PUBLIC_APP_URL || process.env.RENDER_EXTERNAL_URL || '')
  .split(',').map((item) => item.trim()).filter(Boolean).map((item) => new URL(item).origin);
const browserConnections = new Set();
const browserAttempts = new Map();
const browserConnectionLimit = 3;
const browserAttemptLimit = 5;
const browserAttemptWindowMs = 10 * 60 * 1000;
const browserSessionMaxMs = 10 * 60 * 1000;

function allowedBrowserOrigin(request) {
  const origin = request.headers.origin;
  if (!origin) return false;
  if (browserOrigins.length) return browserOrigins.includes(origin);
  const host = request.headers.host;
  return host && /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host)
    && (origin === `http://${host}` || origin === `https://${host}`);
}

function validTwilioSocketRequest(request) {
  const token = process.env.TWILIO_AUTH_TOKEN;
  if (!token) return false;
  const signature = request.headers['x-twilio-signature'] || '';
  const url = `wss://${request.headers.host}${request.url}`;
  return twilio.validateRequest(token, signature, url, {})
    || twilio.validateRequest(token, signature, `${url}/`, {});
}

const bookingTools = [{ functionDeclarations: [{
  name: 'save_hotel_booking',
  description: 'Save a hotel reservation only after the guest has confirmed the complete booking summary. This records a request for hotel staff to confirm availability; it does not charge the guest.',
  parameters: {
    type: 'OBJECT',
    properties: {
      guest_name: { type: 'STRING', description: 'Guest full name' },
      phone: { type: 'STRING', description: 'Phone number for follow-up' },
      check_in: { type: 'STRING', description: 'Check-in date in YYYY-MM-DD format' },
      check_out: { type: 'STRING', description: 'Check-out date in YYYY-MM-DD format' },
      guests: { type: 'INTEGER', description: 'Number of guests' },
      room_type: { type: 'STRING', description: 'Requested room type, or standard if not specified' },
      notes: { type: 'STRING', description: 'Optional requests or empty string' },
    },
    required: ['guest_name', 'phone', 'check_in', 'check_out', 'guests', 'room_type', 'notes'],
  },
}] }];

async function saveBooking(args) {
  if (!validBooking(args)) return { ok: false, message: 'The booking details are incomplete or invalid. Ask the guest to correct them; do not say it was saved.' };
  const { BOOKING_WEBHOOK_URL: url, BOOKING_WEBHOOK_SECRET: secret } = process.env;
  if (!url || !secret) return { ok: false, message: 'Google Sheets is not connected yet. Tell the guest the request was not saved.' };
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ secret, booking: args }),
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) throw new Error(`Booking sheet returned HTTP ${response.status}`);
  const result = await response.json();
  if (!result.ok) throw new Error(result.error || 'Could not save booking');
  return { ok: true, booking_id: result.booking_id, message: 'Request saved. The hotel will confirm availability.' };
}

async function handleBookingToolCall(session, toolCall) {
  const responses = [];
  for (const call of toolCall.functionCalls || []) {
    let result;
    try {
      if (call.name !== 'save_hotel_booking') throw new Error('Unknown booking action');
      result = await saveBooking(call.args || {});
    } catch (error) {
      console.error('Booking save failed:', error.message);
      result = { ok: false, message: 'Could not save the request. Apologize and offer to take the details for a staff member.' };
    }
    responses.push({ id: call.id, name: call.name, response: result });
  }
  if (responses.length) session.sendToolResponse({ functionResponses: responses });
}

const hotelPrompt = `შენ ხარ სასტუმროს თავაზიანი ქართული სატელეფონო მიმღები. ესაუბრე ბუნებრივ, მოკლე ქართულად; თუ სტუმარი ინგლისურად გელაპარაკება, უპასუხე ინგლისურად. დააზუსტე ჯავშნის მოთხოვნა: სტუმრის სრული სახელი, საკონტაქტო ტელეფონი, შესვლისა და გასვლის თარიღები, სტუმრების რაოდენობა და სასურველი ოთახის ტიპი. თარიღები გაიმეორე სრულად და გამოიყენე YYYY-MM-DD. არასოდეს გამოიგონო ფასები, თავისუფალი ნომრები ან სასტუმროს წესები; თქვი, რომ ხელმისაწვდომობას თანამშრომელი დაადასტურებს. სანამ ჯავშნის ჩაწერის ხელსაწყოს გამოიძახებ, ხმამაღლა ჩამოთვალე ყველა დეტალი და პირდაპირ ჰკითხე, ადასტურებს თუ არა სტუმარი. ხელსაწყო გამოიძახე მხოლოდ მკაფიო თანხმობის შემდეგ. თუ სტუმარი უარს იტყვის ან შეცვლის რამეს, ჯერ განაახლე შეჯამება და ხელახლა მოითხოვე დასტური. წარმატებული ჩაწერის შემდეგ უთხარი, რომ მოთხოვნა მიღებულია და სასტუმრო ხელმისაწვდომობას დაუკავშირდება. თუ შენახვა ვერ მოხერხდა, არ თქვა, რომ ჯავშანი გაკეთდა. ჯავშანი მხოლოდ მოთხოვნაა, არა გარანტირებული ოთახი და არა გადახდა. `;
const georgiaToday = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Tbilisi', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());

function validBooking(b) {
  const validDate = (value) => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
    && !Number.isNaN(Date.parse(`${value}T00:00:00Z`))
    && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
  return typeof b.guest_name === 'string' && b.guest_name.trim().length > 0
    && typeof b.phone === 'string' && b.phone.trim().length >= 5
    && validDate(b.check_in) && validDate(b.check_out) && b.check_out > b.check_in
    && Number.isInteger(b.guests) && b.guests > 0 && b.guests <= 20
    && typeof b.room_type === 'string' && b.room_type.trim().length > 0;
}

app.get('/health', (_req, res) => res.json({ ok: true }));
app.use(express.static(path.join(appDir, '../public')));

app.post('/voice', (req, res) => {
  const authToken = process.env.TWILIO_AUTH_TOKEN;
  if (!authToken) return res.status(503).send('Phone service is not configured.');
  const signature = req.header('x-twilio-signature') || '';
  const valid = twilio.validateRequest(authToken, signature, `${baseUrl.origin}/voice`, req.body);
  if (!valid) return res.sendStatus(403);
  const response = new twilio.twiml.VoiceResponse();
  response.connect().stream({ url: wsUrl });
  res.type('text/xml').send(response.toString());
});

server.on('upgrade', (request, socket, head) => {
  const pathname = new URL(request.url, baseUrl).pathname;
  if (pathname === '/media') {
    if (!validTwilioSocketRequest(request)) {
      socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      return socket.destroy();
    }
    wss.handleUpgrade(request, socket, head, (ws) => wss.emit('connection', ws, request));
    return;
  }
  if (pathname === '/browser') {
    const ip = String(request.headers['x-forwarded-for'] || request.socket.remoteAddress || 'unknown').split(',')[0].trim();
    const now = Date.now();
    const recentAttempts = (browserAttempts.get(ip) || []).filter((time) => now - time < browserAttemptWindowMs);
    if (!allowedBrowserOrigin(request) || browserConnections.size >= browserConnectionLimit || recentAttempts.length >= browserAttemptLimit) {
      socket.write('HTTP/1.1 429 Too Many Requests\r\nConnection: close\r\n\r\n');
      return socket.destroy();
    }
    recentAttempts.push(now);
    browserAttempts.set(ip, recentAttempts);
    browserWss.handleUpgrade(request, socket, head, (ws) => browserWss.emit('connection', ws, request));
    return;
  }
  socket.destroy();
});

// Twilio sends G.711 μ-law at 8 kHz; Gemini Live accepts little-endian PCM.
function muLawToPcm8(input) {
  const pcm = new Int16Array(input.length);
  for (let i = 0; i < input.length; i++) {
    const value = (~input[i]) & 0xff;
    const sign = value & 0x80;
    const exponent = (value >> 4) & 0x07;
    const mantissa = value & 0x0f;
    let sample = ((mantissa << 3) + 0x84) << exponent;
    sample -= 0x84;
    pcm[i] = sign ? -sample : sample;
  }
  return pcm;
}

function pcm8ToPcm16k(input) {
  const output = Buffer.alloc(input.length * 4);
  for (let i = 0; i < input.length; i++) {
    const sample = input[i];
    output.writeInt16LE(sample, i * 4);
    output.writeInt16LE(sample, i * 4 + 2);
  }
  return output;
}

function pcmSampleToMuLaw(sample) {
  const BIAS = 0x84;
  const CLIP = 32635;
  let magnitude = sample < 0 ? -sample : sample;
  magnitude = Math.min(magnitude, CLIP) + BIAS;
  const sign = sample < 0 ? 0x80 : 0;
  let exponent = 7;
  for (let mask = 0x4000; exponent > 0 && !(magnitude & mask); exponent--, mask >>= 1) { /* find segment */ }
  const mantissa = (magnitude >> (exponent + 3)) & 0x0f;
  return (~(sign | (exponent << 4) | mantissa)) & 0xff;
}

function pcm24kToMuLaw8k(pcmBytes) {
  const sampleCount = Math.floor(pcmBytes.length / 6);
  const result = Buffer.alloc(sampleCount);
  for (let i = 0; i < sampleCount; i++) result[i] = pcmSampleToMuLaw(pcmBytes.readInt16LE(i * 6));
  return result;
}

function sendAudio(ws, streamSid, muLaw) {
  const frameSize = 1600; // 200 ms at 8 kHz
  for (let offset = 0; offset < muLaw.length; offset += frameSize) {
    ws.send(JSON.stringify({ event: 'media', streamSid, media: { payload: muLaw.subarray(offset, offset + frameSize).toString('base64') } }));
  }
}

wss.on('connection', (ws) => {
  let streamSid;
  let gemini;
  let stopped = false;
  let bookingPending = false;

  ws.on('message', async (raw) => {
    let message;
    try { message = JSON.parse(raw.toString()); } catch { return; }

    if (message.event === 'start') {
      streamSid = message.start.streamSid;
      try {
        gemini = await ai.live.connect({
          model: process.env.GEMINI_LIVE_MODEL || 'gemini-3.1-flash-live-preview',
          callbacks: {
            onmessage: (message) => {
              const serverContent = message.serverContent;
              if (message.toolCall) {
                bookingPending = true;
                void handleBookingToolCall(gemini, message.toolCall).finally(() => { bookingPending = false; });
              }
              if (serverContent?.inputTranscription?.text) {
                console.log(`[${streamSid}] caller: ${serverContent.inputTranscription.text}`);
              }
              if (serverContent?.interrupted && streamSid && ws.readyState === ws.OPEN) {
                ws.send(JSON.stringify({ event: 'clear', streamSid }));
              }
              for (const part of serverContent?.modelTurn?.parts || []) {
                if (part.inlineData?.data && streamSid && ws.readyState === ws.OPEN) {
                  const pcm = Buffer.from(part.inlineData.data, 'base64');
                  sendAudio(ws, streamSid, pcm24kToMuLaw8k(pcm));
                }
              }
            },
            onerror: (event) => console.error('Gemini Live error:', event.message),
          },
          config: {
            responseModalities: [Modality.AUDIO],
            inputAudioTranscription: {},
            tools: bookingTools,
            systemInstruction: `${hotelPrompt} დღევანდელი თარიღია ${georgiaToday}.`,
            speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: process.env.GEMINI_VOICE_NAME || 'Kore' } } },
          },
        });
        gemini.sendClientContent({
          turns: [{ role: 'user', parts: [{ text: 'დაიწყე სატელეფონო საუბარი მოკლე მისალმებით ქართულად.' }] }],
          turnComplete: true,
        });
        console.log(`[${streamSid}] Gemini Live session opened`);
      } catch (error) {
        console.error('Could not start Gemini Live session:', error.message);
        if (ws.readyState === ws.OPEN) ws.close(1011, 'Could not start voice service');
      }
    } else if (message.event === 'media' && gemini && !bookingPending) {
      const mulaw = Buffer.from(message.media.payload, 'base64');
      const pcm16 = pcm8ToPcm16k(muLawToPcm8(mulaw));
      gemini.sendRealtimeInput({ audio: { data: pcm16.toString('base64'), mimeType: 'audio/pcm;rate=16000' } });
    } else if (message.event === 'stop') {
      stopped = true;
      gemini?.close();
    }
  });

  ws.on('close', () => { stopped = true; gemini?.close(); });
  ws.on('error', (error) => console.error('Media WebSocket error:', error.message));
});

browserWss.on('connection', (ws) => {
  browserConnections.add(ws);
  const sessionTimeout = setTimeout(() => ws.close(1001, 'Demo session limit reached'), browserSessionMaxMs);
  let gemini;
  let stopped = false;
  let bookingPending = false;
  let hasStarted = false;

  ws.on('message', async (raw) => {
    let message;
    try { message = JSON.parse(raw.toString()); } catch { return; }
    if (message.type === 'start' && !gemini && !hasStarted) {
      hasStarted = true;
      try {
        gemini = await ai.live.connect({
          model: process.env.GEMINI_LIVE_MODEL || 'gemini-3.1-flash-live-preview',
          callbacks: {
            onmessage: (message) => {
              const content = message.serverContent;
              if (message.toolCall) {
                bookingPending = true;
                void handleBookingToolCall(gemini, message.toolCall).finally(() => { bookingPending = false; });
              }
              if (content?.inputTranscription?.text && ws.readyState === ws.OPEN) {
                ws.send(JSON.stringify({ type: 'transcript', text: content.inputTranscription.text }));
              }
              if (content?.interrupted && ws.readyState === ws.OPEN) {
                ws.send(JSON.stringify({ type: 'interrupted' }));
              }
              for (const part of content?.modelTurn?.parts || []) {
                if (part.inlineData?.data && ws.readyState === ws.OPEN) {
                  ws.send(JSON.stringify({ type: 'audio', data: part.inlineData.data }));
                }
              }
            },
            onerror: (event) => {
              console.error('Gemini Live error:', event.message);
              if (!stopped && ws.readyState === ws.OPEN) {
                ws.send(JSON.stringify({ type: 'error', message: event.message }));
              }
            },
          },
          config: {
            responseModalities: [Modality.AUDIO],
            inputAudioTranscription: {},
            tools: bookingTools,
            systemInstruction: `${hotelPrompt} დღევანდელი თარიღია ${georgiaToday}.`,
            speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: process.env.GEMINI_VOICE_NAME || 'Kore' } } },
          },
        });
        ws.send(JSON.stringify({ type: 'ready' }));
        gemini.sendClientContent({
          turns: [{ role: 'user', parts: [{ text: 'დაიწყე საუბარი მოკლე მისალმებით ქართულად.' }] }],
          turnComplete: true,
        });
      } catch (error) {
        if (ws.readyState === ws.OPEN) ws.send(JSON.stringify({ type: 'error', message: error.message }));
      }
    } else if (message.type === 'audio' && gemini && !bookingPending && typeof message.data === 'string') {
      gemini.sendRealtimeInput({ audio: { data: message.data, mimeType: 'audio/pcm;rate=16000' } });
    } else if (message.type === 'stop') {
      stopped = true;
      gemini?.close();
      gemini = undefined;
    }
  });

  ws.on('close', () => {
    stopped = true;
    clearTimeout(sessionTimeout);
    browserConnections.delete(ws);
    gemini?.close();
  });
  ws.on('error', (error) => console.error('Browser demo WebSocket error:', error.message));
});

server.listen(port, () => console.log(`Georgian phone agent listening on port ${port}`));
