/** Wires the ASK state machine to the recorder, the API and speech. */
import { useCallback, useEffect, useReducer, useRef } from "react";
import { ApiError, type AnswerOut } from "@wol/shared-types";
import { useApp } from "../state/AppContext";
import { useLive } from "../state/LiveContext";
import { askErrorFromStatus, askReducer, initialAsk, type AskErrorKind } from "./askMachine";
import { haptic } from "./media";
import { QuestionRecorder, RecorderError } from "./recorder";
import { speechSupportFor, useVoices } from "./useVoices";

export function useAsk(sessionId: string | null) {
  const { api, speech, prefs } = useApp();
  // setAiRecording: during a human call the call microphone is paused while the AI question is recorded,
  // so the helper does not hear it and - more importantly - ASR only ever receives this intentional recording
  const { onEvent, setAiRecording } = useLive();
  const [state, dispatch] = useReducer(askReducer, initialAsk);
  const recorder = useRef<QuestionRecorder | null>(null);
  const started = useRef<number>(-1);
  const stateRef = useRef(state);
  stateRef.current = state;
  const voices = useVoices();
  const voicesRef = useRef(voices);
  const prefsRef = useRef(prefs);
  prefsRef.current = prefs;
  voicesRef.current = voices;

  const speakAnswer = useCallback(
    (a: AnswerOut) => {
      if (speechSupportFor(speech.available, voicesRef.current, a.language) !== "ok") return false;
      return speech.speakAnswer(a.spoken_text || a.text, a.language, {
        onStart: () => dispatch({ type: "SPEECH_START" }),
        onEnd: () => dispatch({ type: "SPEECH_END" }),
      });
    },
    [speech],
  );

  // run the question request whenever the machine enters "retrieving" for a new request id
  useEffect(() => {
    if (state.phase !== "retrieving" || started.current === state.requestId || !sessionId) return;
    const rid = state.requestId;
    started.current = rid;
    const s = stateRef.current;
    api
      .ask({
        session_id: sessionId,
        text: s.transcript,
        language: prefs.lang,
        input_mode: s.inputMode,
        transcript_original: s.inputMode === "voice" ? s.transcriptOriginal : null,
        asr_ms: s.inputMode === "voice" ? s.asrMs : null,
        asr_model: s.inputMode === "voice" ? s.asrModel : null,
      })
      .then((a) => {
        if (stateRef.current.requestId !== rid) return; // cancelled
        // speakAnswers=false: the answer is shown and announced by the screen reader; Replay still speaks it
        const canSpeak = prefsRef.current.speakAnswers && speechSupportFor(speech.available, voicesRef.current, a.language) === "ok";
        dispatch({ type: "ANSWER", answer: a, canSpeak, requestId: rid });
        haptic(30, prefs.haptics);
        if (canSpeak) speakAnswer(a);
      })
      .catch((e: unknown) => {
        const st = e instanceof ApiError ? e.status : -1;
        let kind: AskErrorKind = askErrorFromStatus(st);
        if (kind === "asr-unavailable") kind = "ai-unavailable"; // 503 from /questions: answer model unavailable
        if (kind === "empty-audio") kind = "server"; // 422 means something else here
        dispatch({ type: "ERROR", kind, detail: e instanceof Error ? e.message : String(e), requestId: rid });
      });
  }, [state.phase, state.requestId, sessionId, api, prefs.lang, prefs.haptics, speech, speakAnswer]);

  // server-side progress ("retrieving" -> later stages)
  useEffect(
    () =>
      onEvent((e) => {
        if (e.type === "answer_stage" && e.session_id === sessionId) dispatch({ type: "STAGE", stage: e.stage, requestId: stateRef.current.requestId });
      }),
    [onEvent, sessionId],
  );

  const stopListening = useCallback(async () => {
    const rec = recorder.current;
    if (!rec || stateRef.current.phase !== "listening") return;
    dispatch({ type: "STOP_LISTENING" });
    haptic([20, 40, 20], prefs.haptics);
    let blob: Blob;
    try {
      blob = await rec.stop();
    } catch {
      speech.setUserBusy(false);
      setAiRecording(false);
      dispatch({ type: "ERROR", kind: "mic-unavailable" });
      return;
    } finally {
      recorder.current = null;
    }
    speech.setUserBusy(false);
    setAiRecording(false);
    try {
      const tr = await api.transcribe(blob, prefs.lang);
      dispatch({ type: "TRANSCRIBED", text: tr.text, asrMs: tr.asr_ms, model: tr.model, autoSubmit: prefs.autoSubmit });
    } catch (e) {
      const st = e instanceof ApiError ? e.status : -1;
      dispatch({ type: "ERROR", kind: askErrorFromStatus(st), detail: e instanceof Error ? e.message : String(e) });
    }
  }, [api, prefs.lang, prefs.autoSubmit, prefs.haptics, speech, setAiRecording]);

  const startListening = useCallback(async () => {
    if (!sessionId) return;
    speech.stop(); // the user wants to talk: silence any answer/notice
    dispatch({ type: "LISTEN" });
    speech.setUserBusy(true);
    setAiRecording(true);
    const rec = new QuestionRecorder(15000, () => void stopListening());
    recorder.current = rec;
    try {
      await rec.start();
      haptic(20, prefs.haptics);
    } catch (e) {
      recorder.current = null;
      speech.setUserBusy(false);
      setAiRecording(false);
      const kind = e instanceof RecorderError && e.kind === "denied" ? "mic-denied" : "mic-unavailable";
      dispatch({ type: "ERROR", kind });
    }
  }, [sessionId, speech, prefs.haptics, stopListening, setAiRecording]);

  const toggleListening = useCallback(() => {
    speech.unlock();
    if (stateRef.current.phase === "listening") void stopListening();
    else void startListening();
  }, [startListening, stopListening, speech]);

  const submitText = useCallback((text: string, inputMode: "voice" | "text" = "text") => {
    speech.unlock();
    speech.stop();
    dispatch({ type: "SUBMIT", text, inputMode });
  }, [speech]);

  const cancel = useCallback(() => {
    recorder.current?.cancel();
    recorder.current = null;
    speech.setUserBusy(false);
    setAiRecording(false);
    dispatch({ type: "CANCEL" });
  }, [speech, setAiRecording]);

  const replay = useCallback(() => {
    const a = stateRef.current.answer;
    if (a && speakAnswer(a)) dispatch({ type: "SPEECH_START" });
  }, [speakAnswer]);

  const stopSpeaking = useCallback(() => {
    speech.stop();
    dispatch({ type: "SPEECH_END" });
  }, [speech]);

  // release the microphone if the screen unmounts mid-recording
  useEffect(
    () => () => {
      if (recorder.current) setAiRecording(false);
      recorder.current?.cancel();
      speech.setUserBusy(false);
    },
    [speech, setAiRecording],
  );

  const support = state.answer ? speechSupportFor(speech.available, voices, state.answer.language) : speechSupportFor(speech.available, voices, prefs.lang);

  return { state, dispatch, toggleListening, submitText, cancel, replay, stopSpeaking, speechSupport: support };
}
