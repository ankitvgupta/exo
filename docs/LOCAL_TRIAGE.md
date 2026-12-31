# Installed local models for email triage

In **Settings → General → Email Analysis**, choose **Local · tev1:latest** or **Local · d1:2b** and save. First-run setup also offers these options without an LLM API key. Selection applies to all accounts on this install. Existing installations keep their current provider until you select a local model.

Install Ollama with native decision support (tested with 0.40.21) and install one of the supported models **on this computer**. Installing the CLI alone does not install model weights. Exo neither installs Ollama nor pulls or redistributes weights. The model's license applies to your use; the license of Ollama itself is not a grant for every model. These identifiers refer to native decision models, not chat or Ollama Cloud:

| Installed tag | Supported registry manifest (SHA-256) |
|---|---|
| `tev1:latest` | `7954dce22bc6c29c3b119656207681d12cb34434fed7caa086bfbc919bef0740` |
| `d1:2b` | `a3b89e90e6a3796b9d13b7ba73e274dc66e75b225266fcb07b2b2ffcdb6948a5` |

When you switch from cloud to local analysis, Exo queues up to ten of the most recently fetched unclassified Inbox messages across accounts. This initial batch skips sent mail and existing decisions, and doesn’t request drafts, sender lookups or archive checks. If your first sync is still in progress, its normal triage takes precedence. Saving unrelated settings does not repeat this batch.

Saving your preference doesn’t mean a message has been classified yet. Under **Settings → General → Email Analysis**, the model name and count show how many decisions Exo has saved from that initial batch. The time beside **Last local request** is for the most recent successful classification request, not the whole batch. Expand it to see the local address and the HTTP status Ollama returned. Exo keeps these details in memory only. Saving a different model or quitting Exo clears them.

If there’s no count, the batch may still be running or there may have been no eligible messages. Check **Settings → Queue** for errors. Exo hides the count while a local analysis needs a retry, even if it already saved other decisions in the batch.

On the first local analysis, Exo reuses the Ollama service at `127.0.0.1:11434`. If no service is listening there, Exo tries to start one using the already-installed `ollama` CLI. Local analysis uses only that fixed loopback address; it never falls back to another host or a cloud provider.

Automatic startup supports the standard macOS Ollama app, trusted Homebrew Ollama installations, and the conventional Linux system binary. Exo never searches an arbitrary shell `PATH`, opens the desktop app, installs software, or replaces a service on a busy port. It waits up to 15 seconds for the CLI to become ready. Switching away from local analysis or quitting Exo stops only a service Exo launched. If your installation is elsewhere, start it manually. An Exo-launched daemon uses its own runtime home and the existing model store (`OLLAMA_MODELS` if absolute, otherwise `~/.ollama/models`).

Exo checks the installed manifest and decision capability before posting the mailbox owner and bounded, quoted-history-stripped email text to Ollama's local `/v1/systemone` endpoint. It uses one Priority/Other choice; no second priority call or generated explanation. Remote analysis prompts and learned preferences remain saved but aren't applied by the local decision head. You can still change Priority manually. Other features such as draft generation, archive-ready analysis and sender lookup have their own settings and are **not** made local by this selection.

First-run local setup leaves automatic drafting and sender lookup off. To opt in to automatic drafting, configure your drafting provider, then select **Settings → General → Agent Drafter → Automatically draft replies to Priority emails** and save. Changing the analysis model on an existing installation does not change these settings.

If a decision cannot be validated, Exo leaves that email unanalyzed and continues with the rest. A service outage or changed tag pauses the affected queue. Check `ollama --version` for the CLI, and `ollama list` for the installed model. If automatic startup fails, start Ollama on `127.0.0.1:11434` yourself. Use **Settings → Queue → Retry pending work** after fixing the problem. Retry targets failed analyses only. Choosing another installed model retries the initial batch without adding follow-up work. Choosing a cloud provider resumes normal analysis but cancels that local-only batch. Neither action reclassifies existing decisions or manual overrides.
