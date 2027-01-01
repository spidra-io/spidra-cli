import { Command } from "commander";
import type { ListTemplatesParams, TemplateDetail, TemplateInput } from "spidra";
import { requireClient } from "../client.js";
import { CliError, EXIT } from "../errors.js";
import { emit, info, printJson, progress, reportCredits, resultStyle, warn, wantsJson } from "../output.js";
import { pollOptions, intOption, readJsonOption } from "./shared.js";

/** `--input key=value`, repeatable. */
const collectInput = (value: string, previous: string[] = []) => [...previous, value];

/** Turns a `key=value` string into the type the template asks for: lists split on commas, numbers, true/false. */
function coerce(field: TemplateInput | undefined, raw: string): unknown {
  const text = raw.trim();
  if (text.startsWith("[") || text.startsWith("{")) {
    try {
      return JSON.parse(text);
    } catch {
      /* fall through: treat it as text */
    }
  }
  switch (field?.type) {
    case "list":
      return text.split(",").map(v => v.trim()).filter(Boolean);
    case "number": {
      const n = Number(text);
      if (Number.isNaN(n)) throw new CliError(`--input ${field.key} needs a number (got "${raw}").`, EXIT.USAGE);
      return n;
    }
    case "boolean":
      if (/^(true|yes|1)$/i.test(text)) return true;
      if (/^(false|no|0)$/i.test(text)) return false;
      throw new CliError(`--input ${field.key} needs true or false (got "${raw}").`, EXIT.USAGE);
    default:
      if (field?.multiple) return text.split(",").map(v => v.trim()).filter(Boolean);
      return text;
  }
}

async function buildInputs(template: TemplateDetail, pairs: string[] = [], json?: string): Promise<Record<string, unknown>> {
  const inputs: Record<string, unknown> = {};
  if (json) {
    const parsed = await readJsonOption(json, "--inputs");
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new CliError("--inputs must be a JSON object.", EXIT.USAGE);
    Object.assign(inputs, parsed);
  }
  for (const pair of pairs) {
    const eq = pair.indexOf("=");
    if (eq <= 0) throw new CliError(`--input takes key=value (got "${pair}").`, EXIT.USAGE);
    const key = pair.slice(0, eq).trim();
    const field = template.inputs.find(i => i.key === key);
    if (!field) {
      const known = template.inputs.map(i => i.key).join(", ");
      throw new CliError(`${template.slug} has no input called "${key}".`, EXIT.USAGE, `Its inputs are: ${known}. See \`spidra templates show ${template.slug}\`.`);
    }
    inputs[key] = coerce(field, pair.slice(eq + 1));
  }
  const missing = template.inputs.filter(i => i.required && inputs[i.key] === undefined && i.default === undefined);
  if (missing.length) {
    throw new CliError(
      `Missing required input${missing.length === 1 ? "" : "s"}: ${missing.map(i => i.key).join(", ")}.`,
      EXIT.USAGE,
      `Pass them with --input, such as --input ${missing[0].key}=${JSON.stringify(missing[0].example ?? "…")}. See \`spidra templates show ${template.slug}\`.`
    );
  }
  return inputs;
}

function describeTemplate(t: TemplateDetail, toFile: boolean): string {
  const { bold, dim } = resultStyle(toFile);
  const lines = [bold(t.title), t.summary];
  if (t.description) lines.push("", t.description);
  lines.push("", bold("Inputs"));
  for (const input of t.inputs) {
    const flags = [input.type, input.required ? "required" : "optional"].join(", ");
    lines.push(`  ${input.key} ${dim(`(${flags})`)}${input.label && input.label !== input.key ? `  ${input.label}` : ""}`);
    if (input.help) lines.push(`      ${dim(input.help)}`);
    if (input.options?.length) lines.push(`      ${dim(`one of: ${input.options.map(o => o.value).join(", ")}`)}`);
    if (input.example !== undefined) lines.push(`      ${dim(`example: ${JSON.stringify(input.example)}`)}`);
  }
  if (t.limits?.length) lines.push("", bold("Limits"), ...t.limits.map(l => `  - ${l}`));
  const example = t.inputs
    .filter(i => i.required)
    .map(i => `--input ${i.key}=${JSON.stringify(Array.isArray(i.example) ? i.example.join(",") : i.example ?? "…")}`)
    .join(" ");
  lines.push("", bold("Run it"), `  spidra templates run ${t.slug} ${example}`.trimEnd());
  return lines.join("\n");
}

export function registerTemplateCommands(program: Command) {
  const templates = program
    .command("templates")
    .description("Ready-made jobs for common sites and tasks: find one, see its inputs, run it");

  templates
    .command("list", { isDefault: true })
    .description("List templates")
    .option("--site <site>", "only templates for this site, such as amazon or google-maps")
    .option("--category <category>", "only this category, such as lead-generation, ecommerce or jobs")
    .option("-s, --search <words>", "only templates that match these words")
    .action(async (opts: { site?: string; category?: string; search?: string }) => {
      const { client } = await requireClient();
      const params: ListTemplatesParams = {
        ...(opts.site ? { site: opts.site } : {}),
        ...(opts.category ? { category: opts.category as ListTemplatesParams["category"] } : {}),
        ...(opts.search ? { q: opts.search } : {}),
      };
      const result = await client.listTemplates(params);
      if (wantsJson()) return printJson(result);
      const { dim } = resultStyle(false);
      if (result.templates.length === 0) {
        info("No templates match. Try fewer filters, or `spidra templates list` for all of them.");
        return;
      }
      const width = Math.min(44, Math.max(...result.templates.map(t => t.slug.length)));
      const rows = result.templates.map(t => `${t.slug.padEnd(width)}  ${t.title}${t.site ? dim(`  ${t.site.name}`) : ""}`);
      await emit(rows.join("\n"));
      info(dim("See a template's inputs with `spidra templates show <slug>`."));
    });

  templates
    .command("show")
    .alias("get")
    .description("Show what a template does and the inputs it takes")
    .argument("<slug>", "the template, from `spidra templates list`")
    .action(async (slug: string) => {
      const { client } = await requireClient();
      const t = await client.getTemplate(slug);
      if (wantsJson()) return printJson(t);
      await emit(describeTemplate(t, false));
    });

  templates
    .command("run")
    .description("Run a template and print its rows as JSON")
    .argument("<slug>", "the template, from `spidra templates list`")
    .option("--input <key=value>", "an input, repeatable; lists take commas: --input areas=Lekki,Ikeja", collectInput)
    .option("--inputs <json|file>", "all inputs as a JSON object, inline or in a file")
    .option("--estimate", "show what the run would cost, without running it")
    .option("-o, --output <file>", "write the rows to a file instead of stdout")
    .option("--timeout <seconds>", "stop waiting after this many seconds (the run keeps going)", intOption(1))
    .addHelpText(
      "after",
      `
Examples:
  spidra templates run google-maps-leads --input query=dentist --input areas="Lekki, Lagos" --estimate
  spidra templates run google-maps-leads --inputs inputs.json -o leads.json`
    )
    .action(async (slug: string, opts: { input?: string[]; inputs?: string; estimate?: boolean; output?: string; timeout?: number }) => {
      const { client } = await requireClient();
      const template = await client.getTemplate(slug);
      const inputs = await buildInputs(template, opts.input, opts.inputs);

      if (opts.estimate) {
        const estimate = await client.estimateTemplate(slug, { inputs });
        if (wantsJson()) return printJson(estimate);
        const credits = estimate.credits === null ? "can't be known before it runs" : `about ${estimate.credits.toLocaleString("en-US")} credits`;
        await emit(`Cost: ${credits}${estimate.note ? `\n${estimate.note}` : ""}`);
        return;
      }

      const spinner = progress();
      spinner.update(`Running ${template.title} …`);
      let run;
      try {
        run = await client.runTemplate(slug, { inputs }, pollOptions(opts.timeout));
      } finally {
        spinner.done();
      }

      if (wantsJson()) return printJson(run);
      if (run.status === "failed" || run.status === "cancelled") {
        throw new CliError(run.error || `The run ${run.status === "failed" ? "failed" : "was cancelled"}.`, EXIT.ERROR, undefined, `run_${run.status}`);
      }
      for (const f of run.failures ?? []) warn(`${f.url}: ${f.error}`);
      await emit(JSON.stringify(run.rows ?? [], null, 2), opts.output);
      info(`${run.rowCount ?? run.rows?.length ?? 0} rows${run.status === "partial" ? " (some pages failed; failed pages are free)" : ""}.`);
      reportCredits(run.creditsUsed);
    });
}
