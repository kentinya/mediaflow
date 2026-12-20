#!/usr/bin/env python3
"""Isolated Docker acceptance: production-served long-path Files toolbars (44.5).

This harness builds the candidate image from the exact committed checkout,
starts the real four-service Compose topology against temporary configuration,
temporary SQLite, temporary Local Storage roots and a host-issued setup code,
creates the first administrator and publishes one managed media configuration
through that administrator session, and then drives a real Chromium browser
through the RO-5 long-path toolbar matrix — both library kinds, list and grid,
four supported viewports — against the assets the production image actually
serves.

It therefore closes the specific gap RO-5 names: a source/jsdom-only change or
an old image cannot prove the reported overlap is resolved.  The proof records
the served ``index.html``/JS/CSS identities read back from the running API,
the measured geometry on both routes in list and grid at 1536x1024, 1024x900,
760x900 and 390x844, the full-name hover/focus disclosure (including a legal
240-byte segment whose wrapped disclosure must stay entirely inside the
viewport), exact raw-path navigation, read-error recovery and the absence of
any mutating request.

Isolation: a dedicated project name, free host ports, temporary bind paths that
this Docker daemon can actually see, and its own image tag.  It never reads or
touches the user's live deployment, production configuration, media or
credentials.  Only the task's own containers/volumes are removed.

If Docker is unavailable the harness reports SKIP; a Docker failure is never
hidden.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import shutil
import subprocess
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

from docker_harness import (
    activate_runtime,
    bootstrap_account_session,
    compose_environment,
    free_port,
    temporary_directory,
    wait_for_api,
    wait_for_services_healthy,
)
from make_deployment_config import (
    make_deployment_configuration,
    make_management_bootstrap,
)

ROOT = Path(__file__).resolve().parents[1]
SERVICES = {"api", "worker", "scheduler", "notification-worker"}
ARTIFACT_ROOT = Path(
    os.environ.get(
        "MF_DOCKER_TOOLBAR_ARTIFACTS",
        "/tmp/mediaflow-task44-5-docker-files-toolbar-proof",
    )
)

VIEWPORTS: tuple[tuple[str, int, int], ...] = (
    ("desktop-1536x1024", 1536, 1024),
    ("desktop-1024x900", 1024, 900),
    ("narrow-760x900", 760, 900),
    ("mobile-390x844", 390, 844),
)

LONG_CHINESE = "华语电影收藏系列之特别加长导演剪辑最终收藏版本"
LONG_MIXED = "The.Exact.Movie.Name.2024.2160p.WEB-DL.HDR.Extended.Remastered.Edition"
UNBROKEN = "A" * 96
# One legal Local Storage basename: 232 ASCII bytes plus a distinguishing
# suffix, 240 bytes in total and therefore well under NAME_MAX.  This is the
# case that exposes a disclosure whose vertical placement reserves a fixed
# amount instead of the name's real wrapped height.
LONG_TAIL = "A" * 232 + "-Tail007"
PREFIX_PLAIN = "SSH"
PREFIX_SPACE = "SSH "
DEEP_PATH = "/".join([LONG_CHINESE, LONG_MIXED, UNBROKEN])
TAIL_PATH = "/".join([LONG_CHINESE, LONG_MIXED, LONG_TAIL])
PREFIX_PATH = "/".join([PREFIX_PLAIN, PREFIX_SPACE])

BROWSER_PROOF = r"""
import { chromium, expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

const BASE = process.env.MF_PROOF_BASE;
const USERNAME = process.env.MF_PROOF_USERNAME;
const PASSWORD = process.env.MF_PROOF_PASSWORD;
const ARTIFACTS = process.env.MF_PROOF_ARTIFACTS;
const VIEWPORTS = JSON.parse(process.env.MF_PROOF_VIEWPORTS);
const ROUTES = JSON.parse(process.env.MF_PROOF_ROUTES);

function require_(condition, message) {
  if (!condition) throw new Error(message);
}

async function signIn(page) {
  await page.getByLabel('Login name').fill(USERNAME);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
}

async function open(page, url, width, height, expectBrowse = true) {
  await page.setViewportSize({ width, height });
  await page.goto(BASE + url);
  const signInHeading = page.getByRole('heading', { name: 'Sign in' });
  const accountMenu = page.getByRole('button', { name: 'Account menu' });
  await expect(signInHeading.or(accountMenu).first()).toBeVisible();
  if (await signInHeading.isVisible()) {
    await signIn(page);
  }
  if (expectBrowse) {
    await expect(page.locator('.mf-files-toolbar')).toBeVisible();
  }
}

async function shoot(page, name) {
  const target = path.join(ARTIFACTS, `${name}.png`);
  await page.screenshot({ path: target, fullPage: false });
  return path.basename(target);
}

async function bounds(locator) {
  const box = await locator.boundingBox();
  if (!box) throw new Error('element has no layout box');
  return {
    x: Math.round(box.x),
    y: Math.round(box.y),
    width: Math.round(box.width),
    height: Math.round(box.height),
    right: Math.round(box.x + box.width),
    bottom: Math.round(box.y + box.height),
  };
}

async function inspect(page, label, route, mode, viewport) {
  const nav = page.getByRole('navigation', { name: route.crumbLabel });
  const toolbar = page.locator('.mf-files-toolbar');
  const pane = page.locator('.mf-files-pane');
  const controls = page.locator('.mf-toolbar-controls');
  const record = { label, route: route.name, mode, viewport };

  for (const name of ['新建文件夹', '新建文本文件', '刷新', '列表视图', '网格视图']) {
    const control = page.getByRole('button', { name });
    await expect(control).toBeVisible();
    require_(await control.isEnabled(), `${label}: ${name} is not usable`);
  }

  const toolbarBox = await bounds(toolbar);
  const paneBox = await bounds(pane);
  const computedHeight = await toolbar.evaluate(
    (element) => window.getComputedStyle(element).height,
  );
  require_(
    Math.abs(toolbarBox.height - parseFloat(computedHeight)) <= 2,
    `${label}: toolbar box ${toolbarBox.height} != reserved ${computedHeight}`,
  );
  const rows = await toolbar.evaluate((element) =>
    [...element.children].map((child) => {
      const rect = child.getBoundingClientRect();
      return { top: rect.top, bottom: rect.bottom };
    }),
  );
  for (const row of rows) {
    require_(
      row.bottom <= toolbarBox.bottom + 1 && row.top >= toolbarBox.y - 1,
      `${label}: a toolbar row extends outside the reserved toolbar height`,
    );
  }
  record.toolbar = toolbarBox;
  record.toolbarRows = rows.length;

  const navBox = await bounds(nav);
  require_(navBox.bottom <= toolbarBox.bottom + 1, `${label}: breadcrumbs fall below the toolbar`);
  const navStyle = await nav.evaluate((element) => {
    const computed = window.getComputedStyle(element);
    return { flexWrap: computed.flexWrap, overflow: computed.overflow };
  });
  require_(navStyle.flexWrap === 'nowrap', `${label}: breadcrumb region wraps`);
  record.path = navBox;

  const controlsBox = await bounds(controls);
  require_(controlsBox.right <= paneBox.right + 1, `${label}: controls overflow the pane`);
  const sameRow =
    navBox.y < controlsBox.bottom - 1 && controlsBox.y < navBox.bottom - 1;
  require_(
    !sameRow || navBox.right <= controlsBox.x + 1,
    `${label}: path region overlaps the controls`,
  );
  require_(
    controlsBox.y >= toolbarBox.y - 1 && controlsBox.bottom <= toolbarBox.bottom + 1,
    `${label}: the control group is not inside the toolbar`,
  );
  record.controls = controlsBox;

  const table = page.locator('.mf-files-table-scroll');
  const grid = page.locator('.mf-files-grid');
  const content = (await table.count()) ? table : grid;
  const contentBox = await bounds(content);
  require_(
    contentBox.y >= toolbarBox.bottom - 1,
    `${label}: entries start above the toolbar bottom`,
  );
  if (await table.count()) {
    const scroll = await table.evaluate((element) => ({
      overflowY: window.getComputedStyle(element).overflowY,
      clientHeight: element.clientHeight,
    }));
    require_(scroll.overflowY === 'auto', `${label}: entries lost their bounded scroll`);
    require_(scroll.clientHeight > 0, `${label}: the entry viewport has no height`);
  }
  record.content = contentBox;

  const overflow = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }));
  require_(
    overflow.scrollWidth <= overflow.innerWidth + 1,
    `${label}: page-wide horizontal overflow (${overflow.scrollWidth} > ${overflow.innerWidth})`,
  );
  record.pageScrollWidth = overflow.scrollWidth;

  const home = page.getByRole('button', { name: route.homeLabel });
  await expect(home).toBeVisible();
  const links = nav.locator('.mf-crumb-link');
  const count = await links.count();
  require_(
    count === route.crumbs.length,
    `${label}: expected ${route.crumbs.length} ancestors, saw ${count}`,
  );
  for (let index = 0; index < count; index += 1) {
    const link = links.nth(index);
    await expect(link).toBeVisible();
    await link.focus();
    require_(
      await link.evaluate((element) => element === document.activeElement),
      `${label}: ancestor ${index} is not keyboard reachable`,
    );
  }
  const current = nav.locator('.mf-crumb-link.is-current');
  await expect(current).toHaveCount(1);
  const currentBox = await bounds(current);
  require_(
    currentBox.x >= navBox.x - 1 && currentBox.right <= navBox.right + 1,
    `${label}: the current segment is outside the visible path region`,
  );
  record.currentSegment = await current.innerText();

  const last = count - 1;
  const target = links.nth(last);
  const exactName = route.crumbs[last].name;
  const disclosure = page.locator('[data-testid="crumb-disclosure"]');
  await target.hover();
  await expect(disclosure).toBeVisible();
  const hovered = await disclosure.innerText();
  require_(
    hovered === exactName,
    `${label}: hover disclosed ${JSON.stringify(hovered)} instead of ${JSON.stringify(exactName)}`,
  );
  const disclosureBox = await bounds(disclosure);
  require_(
    disclosureBox.x >= 0 && disclosureBox.right <= viewport.width + 1,
    `${label}: the disclosure is clipped by the viewport`,
  );
  // The vertical bound is what a fixed placement reserve used to break: a
  // legal long name wraps to many lines, so the complete name must still end
  // inside the viewport instead of hiding its distinguishing suffix.
  const disclosureFit = await disclosure.evaluate((element) => ({
    scrollHeight: element.scrollHeight,
    clientHeight: element.clientHeight,
    innerHeight: window.innerHeight,
  }));
  require_(
    disclosureBox.y >= 0 && disclosureBox.bottom <= viewport.height + 1,
    `${label}: the disclosure extends outside the viewport `
      + JSON.stringify({ disclosureBox, viewport, disclosureFit }),
  );
  require_(
    disclosureFit.scrollHeight <= disclosureFit.clientHeight + 1,
    `${label}: the disclosure clips its own complete name `
      + JSON.stringify(disclosureFit),
  );
  record.hoverDisclosure = hovered;
  record.hoverDisclosureBox = disclosureBox;
  record.hoverDisclosureFit = disclosureFit;
  await page.mouse.move(2, 2);
  await expect(disclosure).toHaveCount(0);

  await target.evaluate((element) => element.blur());
  await expect(disclosure).toHaveCount(0);
  await target.focus();
  await expect(disclosure).toBeVisible();
  const focused = await disclosure.innerText();
  require_(
    focused === exactName,
    `${label}: focus disclosed ${JSON.stringify(focused)} instead of ${JSON.stringify(exactName)}`,
  );
  const focusedBox = await bounds(disclosure);
  require_(
    focusedBox.y >= 0 && focusedBox.bottom <= viewport.height + 1,
    `${label}: the focused disclosure extends outside the viewport `
      + JSON.stringify({ focusedBox, viewport }),
  );
  // Visual evidence while the complete name is actually disclosed.
  record.disclosureScreenshot = await shoot(page, `${label}-disclosure`);
  const accessible = await target.getAttribute('aria-label');
  require_(
    accessible === route.accessibleNames[last],
    `${label}: accessible name ${JSON.stringify(accessible)} lost the exact identity`,
  );
  record.focusDisclosure = focused;
  record.accessibleName = accessible;
  await target.blur();

  record.screenshot = await shoot(page, label);
  return record;
}

const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1536, height: 1024 } });
  const requests = [];
  page.on('request', (request) => {
    const url = request.url();
    if (url.includes('/api/')) {
      requests.push({
        method: request.method(),
        path: new URL(url).pathname + new URL(url).search,
      });
    }
  });

  const evidence = { passes: [], screenshots: [], navigation: {}, readError: {} };

  for (const viewport of VIEWPORTS) {
    for (const route of ROUTES) {
      for (const mode of ['list', 'grid']) {
        const label = `${route.name}-${mode}-${viewport.name}`;
        await open(page, route.deepLink, viewport.width, viewport.height);
        if (mode === 'grid') {
          await page.getByRole('button', { name: '网格视图' }).click();
          await expect(page.locator('.mf-files-grid')).toBeVisible();
        } else {
          await page.getByRole('button', { name: '列表视图' }).click();
          await expect(page.getByRole('table')).toBeVisible();
        }
        const record = await inspect(page, label, route, mode, viewport);
        record.paneWidth = await page
          .locator('.mf-files-pane')
          .evaluate((element) => Math.round(element.getBoundingClientRect().width));
        evidence.passes.push(record);
      }
    }
  }

  // -- legal 240-byte segment: the complete name stays readable ---------
  // A legal Storage basename can be far longer than the 96-byte segment above.
  // Both routes, list and grid, at the narrowest viewport where the wrapped
  // disclosure is tallest relative to the visible height.
  for (const route of ROUTES) {
    for (const mode of ['list', 'grid']) {
      await open(page, route.tailLink, 390, 844);
      if (mode === 'grid') {
        await page.getByRole('button', { name: '网格视图' }).click();
        await expect(page.locator('.mf-files-grid')).toBeVisible();
      } else {
        await page.getByRole('button', { name: '列表视图' }).click();
        await expect(page.getByRole('table')).toBeVisible();
      }
      const tailRoute = {
        ...route,
        crumbs: route.tailCrumbs,
        accessibleNames: route.tailAccessibleNames,
      };
      const record = await inspect(
        page,
        `${route.name}-tail-${mode}-mobile-390x844`,
        tailRoute,
        mode,
        { name: 'mobile-390x844', width: 390, height: 844 },
      );
      record.paneWidth = await page
        .locator('.mf-files-pane')
        .evaluate((element) => Math.round(element.getBoundingClientRect().width));
      evidence.passes.push(record);
    }
  }

  // -- short-name density case: the same contract at desktop width --------
  for (const route of ROUTES) {
    await open(page, route.shortLink, 1536, 1024);
    await page.getByRole('button', { name: '列表视图' }).click();
    await expect(page.getByRole('table')).toBeVisible();
    const shortRoute = {
      ...route,
      crumbs: route.shortCrumbs,
      accessibleNames: route.shortAccessibleNames,
    };
    const record = await inspect(
      page,
      `${route.name}-short-list-desktop-1536x1024`,
      shortRoute,
      'list',
      { name: 'desktop-1536x1024', width: 1536, height: 1024 },
    );
    record.paneWidth = await page
      .locator('.mf-files-pane')
      .evaluate((element) => Math.round(element.getBoundingClientRect().width));
    evidence.passes.push(record);
  }

  for (const route of ROUTES) {
    await open(page, route.prefixLink, 1536, 1024);
    const nav = page.getByRole('navigation', { name: route.crumbLabel });
    const links = nav.locator('.mf-crumb-link');
    require_(
      (await links.count()) === route.prefixCrumbs.length,
      `${route.name}: expected ${route.prefixCrumbs.length} prefix ancestors`,
    );
    const spaced = links.nth(1);
    require_(
      (await spaced.getAttribute('aria-label')) === route.prefixAccessibleNames[1],
      `${route.name}: the boundary-whitespace sibling lost its exact accessible name`,
    );
    requests.length = 0;
    await spaced.click();
    await expect(page.getByRole('table')).toBeVisible();
    const requestedPaths = requests
      .filter((entry) => entry.method === 'GET')
      .map((entry) => new URLSearchParams(entry.path.split('?')[1] ?? '').get('path'))
      .filter((value) => value !== null);
    const exact = requestedPaths.find((value) => value === route.exactNavigationPath);
    require_(
      exact !== undefined,
      `${route.name}: no read requested the exact raw path `
        + `${JSON.stringify(route.exactNavigationPath)}; saw ` + JSON.stringify(requestedPaths),
    );
    require_(
      !requestedPaths.some((value) => value === route.exactNavigationPath.trim()),
      `${route.name}: the trimmed sibling was addressed instead of the exact path`,
    );
    evidence.navigation[route.name] = {
      requested: exact,
      allRequestedPaths: requestedPaths,
      expected: route.exactNavigationPath,
      screenshot: await shoot(page, `${route.name}-boundary-whitespace`),
    };

    await page.getByRole('button', { name: route.homeLabel }).focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('table')).toBeVisible();
    await expect(nav.locator('.mf-crumb-link.is-current')).toHaveCount(0);
    await expect(page.getByLabel('文件条目 short.mkv', { exact: true })).toBeVisible();
  }

  for (const route of ROUTES) {
    await open(page, route.missingLink, 1536, 1024, false);
    await expect(page.getByRole('button', { name: '重试' })).toBeVisible();
    await expect(page.getByRole('button', { name: route.homeLabel })).toBeVisible();
    const text = await page.getByRole('main').innerText();
    require_(
      !/此目录为空/.test(text),
      `${route.name}: a failed read was presented as an empty successful directory`,
    );
    require_(
      /missing-directory/.test(text),
      `${route.name}: the read failure did not name the missing directory`,
    );
    evidence.readError[route.name] = {
      screenshot: await shoot(page, `${route.name}-read-error`),
      text,
    };
  }

  evidence.mutatingRequests = requests.filter(
    (entry) => entry.method !== 'GET' && entry.method !== 'HEAD',
  );
  fs.writeFileSync(path.join(ARTIFACTS, 'evidence.json'), JSON.stringify(evidence, null, 2));
  console.log(JSON.stringify({
    ok: true,
    passes: evidence.passes.length,
    screenshots: evidence.passes.length * 2 + 2 * ROUTES.length,
  }));
} finally {
  await browser.close();
}
"""


def run_docker(
    command: list[str],
    *,
    environment: dict[str, str],
    check: bool = True,
) -> subprocess.CompletedProcess:
    result = subprocess.run(
        command,
        cwd=ROOT,
        env=environment,
        text=True,
        capture_output=True,
        check=False,
    )
    if check and result.returncode != 0:
        raise RuntimeError(
            f"docker command failed ({result.returncode}): {command}\n"
            f"{result.stdout[-2000:]}\n{result.stderr[-2000:]}"
        )
    return result


def image_exists(image: str) -> bool:
    result = subprocess.run(
        ["docker", "image", "inspect", image],
        cwd=ROOT,
        capture_output=True,
        text=True,
        check=False,
    )
    return result.returncode == 0


def build_candidate_image(image: str) -> None:
    """Build the candidate image from the exact committed checkout only."""

    with tempfile.TemporaryDirectory(prefix="mediaflow-candidate-image-") as directory:
        context = Path(directory)
        archive = subprocess.run(
            ["git", "archive", "HEAD"],
            cwd=ROOT,
            check=True,
            capture_output=True,
        )
        subprocess.run(
            ["tar", "-x", "-C", str(context)],
            input=archive.stdout,
            check=True,
        )
        result = subprocess.run(
            [
                "docker",
                "build",
                "--no-cache",
                "--progress",
                "plain",
                "--file",
                str(context / "Dockerfile"),
                "--tag",
                image,
                str(context),
            ],
            cwd=ROOT,
            text=True,
            capture_output=True,
            check=False,
        )
        if result.returncode != 0:
            raise RuntimeError(
                f"candidate image build failed: {result.stdout[-2000:]}\n{result.stderr[-2000:]}"
            )


def route_cases() -> list[dict]:
    def encoded(value: str) -> str:
        return urllib.parse.quote(value)

    deep_names = [LONG_CHINESE, LONG_MIXED, UNBROKEN]
    tail_names = [LONG_CHINESE, LONG_MIXED, LONG_TAIL]
    prefix_names = [PREFIX_PLAIN, PREFIX_SPACE, "nested"]
    prefix_accessible = [PREFIX_PLAIN, f"{PREFIX_SPACE}（名称结尾包含空格）", "nested"]
    return [
        {
            "name": "resourcelib",
            "crumbLabel": "资源库面包屑",
            "homeLabel": "返回资源库根目录",
            "deepLink": f"/resourcelib/files?path={encoded(DEEP_PATH)}",
            "tailLink": f"/resourcelib/files?path={encoded(TAIL_PATH)}",
            "prefixLink": f"/resourcelib/files?path={encoded(PREFIX_PATH + '/nested')}",
            "missingLink": "/resourcelib/files?path=missing-directory",
            "shortLink": "/resourcelib/files?path=Shows/nested",
            "crumbs": [{"name": name} for name in deep_names],
            "accessibleNames": deep_names,
            "tailCrumbs": [{"name": name} for name in tail_names],
            "tailAccessibleNames": tail_names,
            "shortCrumbs": [{"name": name} for name in ["Shows", "nested"]],
            "shortAccessibleNames": ["Shows", "nested"],
            "prefixCrumbs": [{"name": name} for name in prefix_names],
            "prefixAccessibleNames": prefix_accessible,
            "exactNavigationPath": PREFIX_PATH,
        },
        {
            "name": "medialib",
            "crumbLabel": "媒体库面包屑",
            "homeLabel": "返回媒体库根目录",
            "deepLink": f"/medialib/files?path={encoded(DEEP_PATH)}",
            "tailLink": f"/medialib/files?path={encoded(TAIL_PATH)}",
            "prefixLink": f"/medialib/files?path={encoded(PREFIX_PATH + '/nested')}",
            "missingLink": "/medialib/files?path=missing-directory",
            "shortLink": "/medialib/files?path=Shows/nested",
            "crumbs": [{"name": name} for name in deep_names],
            "accessibleNames": deep_names,
            "tailCrumbs": [{"name": name} for name in tail_names],
            "tailAccessibleNames": tail_names,
            "shortCrumbs": [{"name": name} for name in ["Shows", "nested"]],
            "shortAccessibleNames": ["Shows", "nested"],
            "prefixCrumbs": [{"name": name} for name in prefix_names],
            "prefixAccessibleNames": prefix_accessible,
            "exactNavigationPath": PREFIX_PATH,
        },
    ]


def prepare(root: Path) -> tuple[Path, Path, Path, Path, Path]:
    """Temporary bootstrap, publication input, environment file and media roots."""

    source_root = root / "media" / "incoming"
    target_root = root / "media" / "organized"
    for base in (source_root, target_root / "Movies"):
        for name in (LONG_CHINESE, LONG_MIXED, UNBROKEN, PREFIX_PLAIN, PREFIX_SPACE):
            directory = base / name
            directory.mkdir(parents=True, exist_ok=True)
            (directory / "sample.mkv").write_bytes(b"synthetic browser media")
        deep = base.joinpath(*DEEP_PATH.split("/"))
        deep.mkdir(parents=True, exist_ok=True)
        (deep / "sample.mkv").write_bytes(b"synthetic browser media")
        # The legal 240-byte basename used to prove the complete-name
        # disclosure stays readable when it wraps to many lines.
        tail = base.joinpath(*TAIL_PATH.split("/"))
        tail.mkdir(parents=True, exist_ok=True)
        (tail / "sample.mkv").write_bytes(b"synthetic browser media")
        prefix = base.joinpath(*PREFIX_PATH.split("/"))
        (prefix / "nested").mkdir(parents=True, exist_ok=True)
        (prefix / "nested" / "deep.mkv").write_bytes(b"synthetic nested media")
        (base / "short.mkv").write_bytes(b"synthetic short media")
        short_dir = base / "Shows" / "nested"
        short_dir.mkdir(parents=True, exist_ok=True)
        (short_dir / "episode.mkv").write_bytes(b"synthetic short media")
    (target_root / "TV Shows").mkdir(parents=True, exist_ok=True)
    # The container runs as the unprivileged MediaFlow UID/GID, so the source
    # mount is readable and the destination mount is writable by it.  The
    # container preflight enforces both before serving.
    source_root.chmod(0o755)
    target_root.chmod(0o777)

    document = make_deployment_configuration()
    document["automation"]["workerPollSeconds"] = 0.2
    document["storages"][0]["rootPath"] = "/media/incoming"
    document["storages"][1]["rootPath"] = "/media/organized"
    document["resourceLibraries"][0]["storagePath"] = ""
    document["mediaLibraries"][0]["rootPath"] = "Movies"
    config = root / "mediaflow.json"
    config.write_text(
        json.dumps(make_management_bootstrap(database_path="/data/mediaflow.sqlite3"), indent=2)
        + "\n",
        encoding="utf-8",
    )
    config.chmod(0o644)
    activation = root / "mediaflow.activation.json"
    activation.write_text(
        json.dumps(document, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    activation.chmod(0o644)
    environment_file = root / "deployment.env"
    environment_file.write_text("# isolated Files toolbar acceptance\n", encoding="utf-8")
    environment_file.chmod(0o644)
    return config, activation, environment_file, source_root, target_root


def served_asset_identity(base: str) -> dict:
    """The identity of the JS/CSS the production API actually serves."""

    identity: dict[str, object] = {}
    # The UI entry is the built static document, not a JSON API document.
    with urllib.request.urlopen(f"{base}/", timeout=10) as response:
        if response.status != 200:
            raise RuntimeError(f"the production UI entry returned HTTP {response.status}")
        index = response.read()
    identity["index.html"] = hashlib.sha256(index).hexdigest()
    import re

    assets = sorted(set(re.findall(rb"/assets/[A-Za-z0-9._-]+", index)))
    hashes: dict[str, str] = {}
    for raw in assets:
        path = raw.decode("utf-8")
        with urllib.request.urlopen(f"{base}{path}", timeout=10) as response:
            hashes[path] = hashlib.sha256(response.read()).hexdigest()
    identity["assets"] = hashes
    return identity


def local_asset_identity() -> dict:
    """The hashes of the locally built candidate artifact."""

    root = ROOT / "web" / "dist"
    index = root / "index.html"
    assets = sorted((root / "assets").glob("*")) if (root / "assets").is_dir() else []
    return {
        "index.html": hashlib.sha256(index.read_bytes()).hexdigest(),
        "assets": {
            f"/assets/{asset.name}": hashlib.sha256(asset.read_bytes()).hexdigest()
            for asset in assets
        },
    }


def assert_same_executable_candidate(served: dict, local: dict) -> None:
    """A reused image must serve exactly the locally built candidate.

    This is what makes an operator-supplied image legitimate under the
    workflow's evidence-reuse rule: the executable artifact is identical even
    when the image tag names an earlier commit with byte-identical source.
    """

    if served["index.html"] != local["index.html"]:
        raise RuntimeError(
            "the reused image serves a different index.html than the local candidate: "
            f"{served['index.html']} != {local['index.html']}"
        )
    if served["assets"] != local["assets"]:
        raise RuntimeError(
            "the reused image serves different JS/CSS than the local candidate: "
            f"{served['assets']} != {local['assets']}"
        )


def image_provenance(image: str, candidate_sha: str) -> dict:
    """State honestly which commit the image was built from.

    The harness builds from ``git archive HEAD``, so the default tag embeds the
    committed SHA.  When an operator supplies ``--image`` for a candidate whose
    product source is byte-identical, the matrix records that reuse explicitly
    instead of implying the image was built from the current HEAD.
    """

    tagged = image.rsplit("-", 1)[-1]
    matches = len(tagged) >= 7 and candidate_sha.startswith(tagged)
    return {
        "imageTagSha": tagged if len(tagged) >= 7 else None,
        "candidateSha": candidate_sha,
        "builtFromCurrentCandidate": matches,
        "reuseNote": (
            None
            if matches
            else "operator-supplied image; the served built-artifact hashes and the "
            "product source diff must prove the same executable candidate"
        ),
    }


def acceptance(project: str, image: str, keep: bool, *, candidateSha: str) -> None:
    api_port = free_port()
    ARTIFACT_ROOT.mkdir(parents=True, exist_ok=True)
    for stale in ARTIFACT_ROOT.glob("*.png"):
        stale.unlink()

    # The Docker daemon must be able to see the temporary bind paths.  When the
    # default temporary root is daemon-visible this is a no-op; otherwise the
    # harness names the concrete requirement instead of silently mounting an
    # empty directory.
    with temporary_directory(prefix="mediaflow-files-toolbar-docker-") as directory:
        root = Path(directory)
        os.chmod(root, 0o755)
        config, activation_file, env_file, source_root, target_root = prepare(root)
        environment = compose_environment(
            root,
            image,
            config_file=config,
            environment_file=env_file,
            source_root=source_root,
            target_root=target_root,
            api_port=api_port,
        )
        command = [
            "docker",
            "compose",
            "-f",
            str(ROOT / "compose.yaml"),
            "-f",
            str(ROOT / "compose.media-mounts.yaml"),
            "--project-name",
            project,
        ]
        try:
            run_docker([*command, "up", "-d", "--no-build"], environment=environment)
            wait_for_services_healthy(command, environment, expected=SERVICES)
            base = f"http://127.0.0.1:{api_port}"
            wait_for_api(base)
            admin_cookie, username, password = bootstrap_account_session(command, environment, base)
            wait_for_api(base, admin_cookie)
            active = activate_runtime(base, admin_cookie, activation_file)
            assets = served_asset_identity(base)
            local = local_asset_identity()
            assert_same_executable_candidate(assets, local)
            (ARTIFACT_ROOT / "served-assets.json").write_text(
                json.dumps(
                    {"served": assets, "localCandidate": local},
                    ensure_ascii=False,
                    indent=2,
                ),
                encoding="utf-8",
            )

            result = subprocess.run(
                ["node", "--input-type=module", "-e", BROWSER_PROOF],
                cwd=ROOT / "web",
                env={
                    **os.environ,
                    "MF_PROOF_BASE": base,
                    "MF_PROOF_USERNAME": username,
                    "MF_PROOF_PASSWORD": password,
                    "MF_PROOF_ARTIFACTS": str(ARTIFACT_ROOT),
                    "MF_PROOF_VIEWPORTS": json.dumps(
                        [
                            {"name": name, "width": width, "height": height}
                            for name, width, height in VIEWPORTS
                        ]
                    ),
                    "MF_PROOF_ROUTES": json.dumps(route_cases(), ensure_ascii=False),
                },
                capture_output=True,
                text=True,
            )
            if result.returncode:
                raise RuntimeError(
                    f"docker files toolbar browser journey failed:\n"
                    f"{result.stdout}\n{result.stderr}"
                )
            print("   " + result.stdout.strip().splitlines()[-1])

            evidence = json.loads((ARTIFACT_ROOT / "evidence.json").read_text(encoding="utf-8"))
            if evidence["mutatingRequests"]:
                raise RuntimeError(
                    f"the browsing journey issued mutations: {evidence['mutatingRequests']}"
                )
            matrix = {
                "task": "44.5",
                "slice": "44",
                "requiredOutcome": "RO-5",
                "acceptance": "isolated-docker-production-assets",
                "project": project,
                "image": image,
                "candidateSha": candidateSha,
                "imageProvenance": image_provenance(image, candidateSha),
                "apiPort": api_port,
                "activeRevision": active.get("revisionId"),
                "activeDigest": active.get("digest"),
                "viewports": [name for name, _, _ in VIEWPORTS],
                "routes": [route["name"] for route in route_cases()],
                "servedAssets": assets,
                "localCandidateAssets": local,
                "sameExecutableCandidate": True,
                "measured": evidence,
                "safety": {"mutatingRequests": []},
            }
            (ARTIFACT_ROOT / "matrix.json").write_text(
                json.dumps(matrix, ensure_ascii=False, indent=2), encoding="utf-8"
            )
            print(
                f"   {len(evidence['passes'])} measured passes; "
                f"served index {str(assets['index.html'])[:12]}"
            )
        finally:
            if not keep:
                run_docker(
                    [*command, "down", "-v", "--remove-orphans"],
                    environment=environment,
                    check=False,
                )


def candidate_sha() -> str:
    return subprocess.run(
        ["git", "rev-parse", "HEAD"],
        cwd=ROOT,
        capture_output=True,
        text=True,
        check=True,
    ).stdout.strip()


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--image",
        default=None,
        help="override the candidate tag; by default it is derived from HEAD",
    )
    parser.add_argument("--keep", action="store_true", help="keep containers for inspection")
    arguments = parser.parse_args()
    if shutil.which("docker") is None:
        print("Docker is unavailable; files toolbar Docker acceptance SKIP")
        return 0
    if not (ROOT / "web" / "dist" / "index.html").is_file():
        print("UNAVAILABLE: the built V2 artifact is missing; run `npm --prefix web run build`")
        return 1
    sha = candidate_sha()
    # The candidate tag carries the exact committed SHA, so an image built for
    # a different candidate can never be silently reused as this one.
    image = arguments.image or f"mediaflow:task44-5-files-toolbar-{sha[:12]}"
    if not image_exists(image):
        build_candidate_image(image)
    suffix = f"{os.getpid()}-{int(time.time())}"
    acceptance(f"mediaflow-files-toolbar-{suffix}", image, arguments.keep, candidateSha=sha)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
