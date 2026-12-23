/** Wording from the original prompter-plotter, tuned for single-colour line drawings. */
export function drawingPrompt(subject: string): string {
  return (
    `A cartoon of a ${subject}. Make it a line drawing. Keep it very simple. ` +
    "Use a black line on a white background only. Try to use long strokes and avoid small details."
  );
}

/** Generate an image with the OpenAI Images API, straight from the browser. */
export async function generateImage(subject: string, apiKey: string, model: string): Promise<Blob> {
  const response = await fetch("https://api.openai.com/v1/images/generations", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({
      model,
      prompt: drawingPrompt(subject),
      size: "1024x1024",
      ...(model.startsWith("dall-e") ? { response_format: "b64_json" } : {}),
    }),
  });
  const body = await response.json();
  if (!response.ok) throw new Error(body?.error?.message ?? `image generation failed (${response.status})`);
  const bytes = Uint8Array.from(atob(body.data[0].b64_json), (c) => c.charCodeAt(0));
  return new Blob([bytes], { type: "image/png" });
}
