import { fileURLToPath } from 'node:url';
const [device] = process.argv.slice(2);
const url = "wss://frontier-audio-ime-ws.doubao.com/ocean/api/v1/ws?aid=401734&device_id=" + device;
const ws = new WebSocket(url, [], { headers: { "Proto-Version": "v2", "X-App-Key": "oime", "app_key": "oime" } });
ws.binaryType = "arraybuffer";
const taskId = "33333333-4444-5555-6666-777777777777";
ws.onmessage = (e) => {
  if (typeof e.data !== "string") { console.log("BIN", Buffer.from(e.data).toString().slice(0,70)); return; }
  const c = JSON.parse(e.data);
  console.log("RECV", c.event, c.status_code, (c.status_text ?? "").slice(0, 70));
  if (c.event === "TaskStarted") {
    const payload = { audio_info: { channel: 1, format: "speech_opus", sample_rate: 16000 }, enable_punctuation: true, enable_speech_rejection: true, extra: { app_name: "oime", did: device, enable_asr_twopas: true, input_mode: "stream" } };
    ws.send(JSON.stringify({ namespace: "ASR", event: "StartSession", token: "OrnqKvSSrs", task_id: taskId, payload }));
  }
};
ws.onclose = (e) => console.log("close", e.code);
ws.onopen = () => ws.send(JSON.stringify({ namespace: "ASR", event: "StartTask", token: "OrnqKvSSrs", task_id: taskId }));
setTimeout(() => process.exit(0), 5000);
