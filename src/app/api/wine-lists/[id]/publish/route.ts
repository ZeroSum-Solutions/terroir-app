import { NextResponse, type NextRequest } from "next/server";
import * as Sentry from "@sentry/nextjs";
import { requireRole } from "@/lib/api/auth";
import { Errors } from "@/lib/api/errors";
import { publicListPath, slugProblem } from "@/lib/wine-list/public-path";

export const runtime = "nodejs";

type Params = Promise<{ id: string }>;

export async function POST(
  request: NextRequest,
  { params }: { params: Params },
) {
  const { id } = await params;
  const auth = await requireRole(["owner", "manager"]);
  if (auth instanceof NextResponse) return auth;
  const { supabase, restaurantId } = auth;

  // ARCH-014: scope BOTH the fetch and the update by restaurant_id.
  // The sibling [id] PATCH/DELETE documents the invariant ("every
  // write on wine_lists is scoped both by id and by restaurant_id");
  // publish must honor it too so cross-tenant publish can't happen
  // even if RLS is relaxed in a future migration.
  const { data: list, error: fetchError } = await supabase
    .from("wine_lists")
    .select("slug, restaurant_id")
    .eq("id", id)
    .eq("restaurant_id", restaurantId)
    .single();

  if (fetchError || !list) {
    return Errors.notFound("Wine list");
  }

  // Determine slug — in priority order:
  // 1. Custom slug from request body (optional)
  // 2. Existing slug on the list (set via PATCH)
  // 3. Auto-generated slug from restaurant name
  let slug: string | null = list.slug;

  // Parse request body for optional custom slug
  let customSlug: string | undefined;
  try {
    const body = await request.json();
    if (body && typeof body.slug === "string") customSlug = body.slug;
  } catch {
    // No body or bad JSON — use existing slug or auto-generate
  }

  // The address the list already has is not a new choice, so the rules for a new one don't apply to it.
  const trimmed = customSlug?.trim().toLowerCase();
  if (customSlug && trimmed !== undefined && customSlug !== list.slug && trimmed !== list.slug) {
    const problem = slugProblem(trimmed);
    if (problem) return Errors.unprocessable("invalid_slug", problem);
    // Check uniqueness within the same restaurant (BND-156: slugs are
    // scoped per-restaurant; two restaurants can each have "dinner").
    const { data: existing } = await supabase
      .from("wine_lists")
      .select("id")
      .eq("slug", trimmed)
      .eq("restaurant_id", restaurantId)
      .neq("id", id)
      .maybeSingle();
    if (existing) {
      return Errors.conflict(
          "slug_collision",
          "This slug is already in use by another list in your restaurant.",
        );
    }
    slug = trimmed;
  } else if (slug && !publicListPath(slug)) {
    // A slug stored before the minimum would publish a page guests can't open.
    return Errors.unprocessable("invalid_slug", slugProblem(slug) ?? "Guests can't open a list at this address. Choose another one.");
  }

  // If still no slug, auto-generate
  if (!slug) {
    const { data: restaurant } = await supabase
      .from("restaurants")
      .select("name")
      .eq("id", list.restaurant_id)
      .single();

    const { data: generatedSlug, error: generateError } = await supabase.rpc("generate_slug", {
      input: restaurant?.name ?? "wine-list",
    });
    if (generateError || !publicListPath(generatedSlug)) {
      const failure = generateError ?? new Error("generate_slug gave no usable address");
      console.error("publish slug generation failed:", failure);
      Sentry.captureException(failure, {
        tags: { surface: "wine-list", phase: "publish-slug" },
        extra: { restaurantId, list_id: id },
      });
      return Errors.internal("An address for this list couldn't be made, so it isn't published. Type one and try again.");
    }
    slug = generatedSlug;
  }

  const { data: rows, error: updateError } = await supabase
    .from("wine_lists")
    .update({
      is_published: true,
      last_published_at: new Date().toISOString(),
      slug,
    })
    .eq("id", id)
    .eq("restaurant_id", restaurantId)
    .select("slug, is_published");

  if (updateError) {
    // Addresses are unique across all restaurants, and the check above sees only this one's.
    if (updateError.code === "23505") {
      return Errors.conflict("slug_collision", "This address is already in use. Choose another one.");
    }
    console.error("publish failed:", updateError);
    Sentry.captureException(updateError, {
      tags: { surface: "wine-list", phase: "publish" },
      extra: { restaurantId, list_id: id },
    });
    return Errors.internal("Publish failed.");
  }

  // An update that matched no row is no error: the list was deleted since it was read.
  const row = rows?.[0];
  if (!row) return Errors.notFound("Wine list");
  if (!row.is_published || row.slug !== slug) {
    const failure = new Error("wine list was not stored as published");
    console.error("publish not confirmed:", failure);
    Sentry.captureException(failure, {
      tags: { surface: "wine-list", phase: "publish-confirm" },
      extra: { restaurantId, list_id: id },
    });
    return Errors.internal("Publish failed.");
  }

  return NextResponse.json({ slug });
}

export async function DELETE(
  _request: NextRequest,
  { params }: { params: Params },
) {
  const { id } = await params;
  const auth = await requireRole(["owner", "manager"]);
  if (auth instanceof NextResponse) return auth;
  const { supabase, restaurantId } = auth;

  // Verify the list exists and belongs to this restaurant
  const { data: list, error: fetchError } = await supabase
    .from("wine_lists")
    .select("id")
    .eq("id", id)
    .eq("restaurant_id", restaurantId)
    .single();

  if (fetchError || !list) {
    return Errors.notFound("Wine list");
  }

  // The address stays, so the same links and QR codes work once the list is published again.
  // Guests can't use it meanwhile: their pages and the database's own rules ask for a published list.
  const { data: rows, error: updateError } = await supabase
    .from("wine_lists")
    .update({ is_published: false })
    .eq("id", id)
    .eq("restaurant_id", restaurantId)
    .select("id");

  if (updateError) {
    console.error("unpublish failed:", updateError);
    Sentry.captureException(updateError, {
      tags: { surface: "wine-list", phase: "unpublish" },
      extra: { restaurantId, list_id: id },
    });
    return Errors.internal("Unpublish failed.");
  }
  if (!rows?.length) return Errors.notFound("Wine list");

  return NextResponse.json({ ok: true });
}
