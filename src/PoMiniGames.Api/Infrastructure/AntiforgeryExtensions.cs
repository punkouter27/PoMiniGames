using Microsoft.AspNetCore.Antiforgery;
using PoMiniGames.Infrastructure.Serialization;

namespace PoMiniGames.Infrastructure;

/// <summary>
/// Antiforgery (CSRF) protection for every state-changing API call.
///
/// There is no sign-in, so there is no ambient credential to ride: identity arrives in the
/// <c>X-Player-Id</c> header, which a browser never attaches by itself. What this closes is
/// the remaining hole — that header is trivially forgeable, and a third-party page can make
/// the browser POST to this origin. The synchroniser token requires two things such a page
/// cannot produce together: a custom header (which a cross-site request cannot send without
/// passing a CORS preflight this host does not answer, since CORS is registered for the
/// local dev ports only) and the paired cookie (which <c>SameSite=Lax</c> withholds from a
/// cross-site POST). The server-side check below is what enforces it; nothing here depends
/// on the browser honouring anything.
///
/// Scope is deliberate, and each exclusion is a real requirement rather than a gap:
/// <list type="bullet">
///   <item><b>Only <c>/api/*</c>.</b> SignalR hubs live at their own roots
///     (<c>/hubs/poracer/lobby</c>, <c>/hubs/couplequiz/game</c>, …). Their POST
///     <c>/negotiate</c> would fail validation because the SignalR client builds its
///     own request pipeline and cannot be taught to attach the header. Hub traffic is
///     covered by the connection's player id plus <c>SameSite=Lax</c> on the token cookie.</item>
///   <item><b>Only unsafe methods.</b> GET/HEAD/OPTIONS/TRACE are required by
///     <see cref="IAntiforgery"/> to be side-effect free, and the token-issuing
///     endpoint is itself a GET so the client can always bootstrap.</item>
/// </list>
///
/// Note that <c>app.UseAntiforgery()</c> alone would NOT satisfy this rule: since
/// .NET 8 that middleware auto-validates only endpoints with form bindings
/// (<c>IFromFormMetadata</c>), and every endpoint in this app takes JSON. The explicit
/// validation below is what actually covers the JSON surface.
/// </summary>
internal static class AntiforgeryExtensions
{
    /// <summary>Header the client echoes the request token back in.</summary>
    public const string HeaderName = "X-CSRF-TOKEN";

    /// <summary>
    /// Cookie holding the antiforgery *cookie token*. Not <c>__Host-</c> prefixed: that
    /// prefix mandates <c>Secure</c>, and development serves the whole app over plain
    /// <c>http://localhost:5080</c>, where a Secure cookie is discarded by the browser and
    /// every write would 403 locally. <see cref="CookieSecurePolicy.SameAsRequest"/> gets
    /// the Secure flag in production (HTTPS) without breaking dev.
    /// </summary>
    private const string CookieName = "PoMiniGames.Antiforgery";

    public static IServiceCollection AddPoMiniGamesAntiforgery(this IServiceCollection services)
    {
        services.AddAntiforgery(options =>
        {
            options.HeaderName = HeaderName;
            options.Cookie.Name = CookieName;
            // HttpOnly stays true: this is the *cookie* half of the pair. The client never
            // reads it — it reads the request token from the JSON endpoint below. Making it
            // script-readable would hand both halves to any XSS payload for nothing.
            options.Cookie.HttpOnly = true;
            options.Cookie.SecurePolicy = CookieSecurePolicy.SameAsRequest;
            // Lax, not Strict: a player arriving from another site (a shared invite link, the
            // QR code) lands through a top-level cross-site navigation, and a Strict cookie would
            // be withheld on it, leaving their first write refused until a reload.
            options.Cookie.SameSite = SameSiteMode.Lax;
        });

        return services;
    }

    /// <summary>
    /// Validates the synchroniser token on every state-changing <c>/api/*</c> request.
    /// Must be registered AFTER <c>UsePlayerIdentity</c>: the token is bound to the player's
    /// identity, so validating it against an anonymous principal would reject the very
    /// token the same player was just issued.
    /// </summary>
    public static WebApplication UsePoMiniGamesAntiforgery(this WebApplication app)
    {
        var antiforgery = app.Services.GetRequiredService<IAntiforgery>();

        app.Use(async (context, next) =>
        {
            if (!RequiresValidation(context))
            {
                await next(context);
                return;
            }

            try
            {
                await antiforgery.ValidateRequestAsync(context);
            }
            catch (AntiforgeryValidationException ex)
            {
                app.Logger.LogWarning(
                    ex,
                    "Antiforgery validation failed for {Method} {Path}.",
                    context.Request.Method,
                    context.Request.Path);

                // 403, not 400: the request was well-formed, it was refused. The typed
                // `error` code is the contract the client's AntiforgeryHandler keys off to
                // decide "refresh the token and replay once" rather than surfacing a
                // failure to the player — a generic 403 is indistinguishable from a real
                // authorization denial and must not trigger a replay.
                context.Response.StatusCode = StatusCodes.Status403Forbidden;
                await context.Response.WriteAsJsonAsync(
                    new AntiforgeryValidationError(
                        "antiforgery_validation_failed",
                        $"A valid '{HeaderName}' header is required for state-changing requests. "
                        + "Fetch one from GET /api/auth/antiforgery-token."),
                    ApiJsonContext.Default.AntiforgeryValidationError);
                return;
            }

            await next(context);
        });

        return app;
    }

    internal sealed record AntiforgeryValidationError(string Error, string Detail);

    /// <summary>
    /// Issues the request token (and sets the paired cookie). Anonymous and safe by
    /// design — possession of the token proves nothing on its own; validation requires
    /// the matching cookie, which only this response can set.
    /// </summary>
    public static IEndpointRouteBuilder MapAntiforgeryEndpoints(this IEndpointRouteBuilder app)
    {
        app.MapGet("/api/auth/antiforgery-token", (HttpContext context, IAntiforgery antiforgery) =>
        {
            if (context.Items.ContainsKey(PlayerIdentityExtensions.SpoofedContextItem))
            {
                return Results.Unauthorized();
            }

            var playerId = context.User.FindFirst("oid")?.Value;
            if (!string.IsNullOrEmpty(playerId))
            {
                PlayerIdentityExtensions.EnsureBindingCookie(context, playerId);
            }

            var tokens = antiforgery.GetAndStoreTokens(context);

            // Never cache: the token is bound to this player's identity, and a shared or
            // browser-cached copy would be replayed for the wrong player after the id
            // changes (data erased, storage cleared) and fail validation.
            context.Response.Headers.CacheControl = "no-store, no-cache, must-revalidate";

            return Results.Ok(new AntiforgeryTokenResponse(
                tokens.RequestToken ?? string.Empty,
                tokens.HeaderName ?? HeaderName));
        })
        .AllowAnonymous()
        .WithTags("Auth")
        .WithSummary("Issues the antiforgery request token required by state-changing /api/* calls.");

        return app;
    }

    private static bool RequiresValidation(HttpContext context)
    {
        if (!HttpMethods.IsPost(context.Request.Method)
            && !HttpMethods.IsPut(context.Request.Method)
            && !HttpMethods.IsPatch(context.Request.Method)
            && !HttpMethods.IsDelete(context.Request.Method))
        {
            return false;
        }

        return context.Request.Path.StartsWithSegments("/api", StringComparison.OrdinalIgnoreCase);
    }

    /// <summary>Response shape of <c>GET /api/auth/antiforgery-token</c>.</summary>
    private sealed record AntiforgeryTokenResponse(string Token, string HeaderName);
}
