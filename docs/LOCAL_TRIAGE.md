# Installed local models for email triage

In **Settings → General → Email Analysis**, choose **Local · tev1:latest** or **Local · d1:2b** and save. First-run setup also offers these options without an LLM API key. Selection applies to all accounts on this install. Existing installations keep their current provider until you select a local model.

Run a trusted Ollama 0.40.21 server on **this computer**, listening on `127.0.0.1:11434`, with a compatible model already installed. Exo does not install Ollama, pull or redistribute weights, change the server configuration, or start or stop the daemon. The model's license applies to your use; the license of Ollama itself is not a grant for every model. These identifiers refer to native decision models, not chat or Ollama Cloud:

| Installed tag | Supported registry manifest (SHA-256) |
|---|---|
| `tev1:latest` | `7954dce22bc6c29c3b119656207681d12cb34434fed7caa086bfbc919bef0740` |
| `d1:2b` | `a3b89e90e6a3796b9d13b7ba73e274dc66e75b225266fcb07b2b2ffcdb6948a5` |

Exo checks the installed manifest and decision capability before posting the mailbox owner and bounded, quoted-history-stripped email text to Ollama's local `/v1/systemone` endpoint. It uses one Priority/Other choice; no second priority call or generated explanation. Remote analysis prompts and learned preferences remain saved but aren't applied by the local decision head. You can still change Priority manually. Other features such as draft generation, archive-ready analysis and sender lookup have their own settings and are **not** made local by this selection.

If the service is unavailable, a tag has changed, or the response cannot be validated, Exo does not classify the email as Other or retry against a cloud model. Check that the expected model is present in `ollama list` and the local service is running. Use **Settings → Queue → Retry pending work** after resolving an installation error. To resume cloud analysis intentionally, choose your cloud provider in Email Analysis and save. Existing analyses and manual overrides are not reclassified by a provider change.
