using Xunit;

// Browser E2E is heavy: each test boots a Kestrel host and a Chromium instance,
// and waits for the Blazor WASM runtime to download and start. Running the two
// collections in parallel starves CPU and makes WASM-boot waits flaky.
// Serialize the whole assembly so each test gets the full machine.
[assembly: Xunit.v3.Parallelization(Mode = Xunit.Sdk.ParallelMode.None)]
