/// <reference types="@raycast/api">

/* 🚧 🚧 🚧
 * This file is auto-generated from the extension's manifest.
 * Do not modify manually. Instead, update the `package.json` file.
 * 🚧 🚧 🚧 */

/* eslint-disable @typescript-eslint/ban-types */

type ExtensionPreferences = {}

/** Preferences accessible in all the extension's commands */
declare type Preferences = ExtensionPreferences

declare namespace Preferences {
  /** Preferences accessible in the `inspect-exif` command */
  export type InspectExif = ExtensionPreferences & {}
  /** Preferences accessible in the `strip-exif` command */
  export type StripExif = ExtensionPreferences & {}
}

declare namespace Arguments {
  /** Arguments passed to the `inspect-exif` command */
  export type InspectExif = {}
  /** Arguments passed to the `strip-exif` command */
  export type StripExif = {}
}

