import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type ReactNode,
} from "react";
import type { DOMOutputSpec } from "@tiptap/pm/model";
import { EditorContent, useEditor, useEditorState, type Editor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { Image } from "@tiptap/extension-image";
import { TextAlign } from "@tiptap/extension-text-align";
import { Color, TextStyle } from "@tiptap/extension-text-style";
import { Placeholder } from "@tiptap/extension-placeholder";
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  Bold,
  ImagePlus,
  Italic,
  Link2,
  Link2Off,
  List,
  ListOrdered,
  Loader2,
  Minus,
  Palette,
  Quote,
  Redo2,
  RemoveFormatting,
  Strikethrough,
  Underline,
  Undo2,
  Upload,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { api } from "@/lib/api";
import { isHtmlBody, textToHtml } from "@/lib/emailHtml";
import { cn } from "@/lib/utils";

type ImageAlign = "left" | "center" | "right";

const IMAGE_SIZES = [
  { value: "25%", label: "Small" },
  { value: "50%", label: "Medium" },
  { value: "75%", label: "Large" },
  { value: "100%", label: "Full width" },
];

const ALIGN_MARGIN: Record<ImageAlign, string> = {
  left: "margin:0 auto 1em 0",
  center: "margin:0 auto 1em auto",
  right: "margin:0 0 1em auto",
};

/**
 * Block image with a size, an alignment and an optional link: <a href><img></a> in the email.
 * Email clients ignore stylesheets, so size and alignment are written inline.
 */
const EmailImage = Image.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      width: {
        default: "100%",
        parseHTML: (el) => el.style.width || el.getAttribute("width") || "100%",
        renderHTML: () => ({}),
      },
      align: {
        default: "center",
        parseHTML: (el) => el.getAttribute("data-align") || "center",
        renderHTML: () => ({}),
      },
      href: {
        default: null,
        parseHTML: (el) => el.closest("a")?.getAttribute("href") ?? null,
        renderHTML: () => ({}),
      },
    };
  },
  renderHTML({ node, HTMLAttributes }) {
    const { width, align, href } = node.attrs as {
      width: string;
      align: ImageAlign;
      href: string | null;
    };
    const img = [
      "img",
      {
        ...HTMLAttributes,
        "data-align": align,
        style: `display:block;width:${width};max-width:100%;height:auto;${ALIGN_MARGIN[align] ?? ALIGN_MARGIN.center}`,
      },
    ] satisfies DOMOutputSpec;
    return href ? ["a", { href, target: "_blank", rel: "noopener noreferrer" }, img] : img;
  },
});

const COLORS = [
  "#111827",
  "#6b7280",
  "#dc2626",
  "#ea580c",
  "#ca8a04",
  "#16a34a",
  "#0e7c66",
  "#2563eb",
  "#7c3aed",
  "#db2777",
];

/** A {{merge field}} is a valid link target too, e.g. a link to {{website}}. */
const allowUri = (url: string, ctx: { defaultValidate: (url: string) => boolean }) =>
  /^\{\{\s*\w+[^}]*\}\}/.test(url) || ctx.defaultValidate(url);

const normaliseUrl = (raw: string) => {
  const url = raw.trim();
  if (!url || /^(https?:|mailto:|tel:|\{\{)/i.test(url)) return url;
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(url)) return `mailto:${url}`;
  return `https://${url.replace(/^\/+/, "")}`;
};

function readAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error("Could not read the file."));
    reader.readAsDataURL(file);
  });
}

async function uploadImage(file: File): Promise<string> {
  if (!/^image\/(png|jpe?g|gif|webp)$/i.test(file.type))
    throw new Error("Choose a PNG, JPG, GIF or WebP image.");
  if (file.size > 5 * 1024 * 1024) throw new Error("Images must be 5 MB or smaller.");
  const { url } = await api.uploadTemplateImage(await readAsDataUrl(file));
  return url;
}

export interface RichTextEditorHandle {
  /** Inserts text (e.g. a merge field) at the cursor. */
  insertText: (text: string) => void;
}

/** Word-style editor for email bodies. The value is HTML; plain-text values are converted on load. */
export const RichTextEditor = forwardRef<
  RichTextEditorHandle,
  {
    id?: string;
    value: string;
    onChange: (html: string) => void;
    onFocus?: () => void;
    placeholder?: string;
    /** Minimum height of the writing area, in rem. */
    minHeight?: number;
    invalid?: boolean;
  }
>(function RichTextEditor(
  { id, value, onChange, onFocus, placeholder, minHeight = 18, invalid },
  ref,
) {
  const lastHtml = useRef<string | null>(null);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const onFocusRef = useRef(onFocus);
  onFocusRef.current = onFocus;
  const toContent = (v: string) => (isHtmlBody(v) ? v : textToHtml(v));

  const editor = useEditor({
    immediatelyRender: false,
    extensions: [
      StarterKit.configure({
        heading: { levels: [1, 2, 3] },
        code: false,
        codeBlock: false,
        link: {
          openOnClick: false,
          autolink: true,
          defaultProtocol: "https",
          isAllowedUri: allowUri,
          HTMLAttributes: { target: "_blank", rel: "noopener noreferrer" },
        },
      }),
      TextStyle,
      Color,
      TextAlign.configure({ types: ["heading", "paragraph"] }),
      EmailImage.configure({ inline: false, allowBase64: false }),
      Placeholder.configure({ placeholder: placeholder ?? "Write your email…" }),
    ],
    content: toContent(value),
    editorProps: {
      attributes: {
        ...(id ? { id } : {}),
        class: "rich-email-content focus:outline-none",
        style: `min-height:${minHeight}rem`,
      },
      // Pasted or dropped image files are uploaded instead of being dropped as huge inline data.
      handlePaste: (view, event) => {
        const files = [...(event.clipboardData?.files ?? [])].filter((f) =>
          f.type.startsWith("image/"),
        );
        if (!files.length) return false;
        void insertFiles(view.state.selection.from, files);
        return true;
      },
      handleDrop: (view, event) => {
        const files = [...(event.dataTransfer?.files ?? [])].filter((f) =>
          f.type.startsWith("image/"),
        );
        if (!files.length) return false;
        const pos =
          view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos ??
          view.state.selection.from;
        void insertFiles(pos, files);
        return true;
      },
    },
    onFocus: () => onFocusRef.current?.(),
    onUpdate: ({ editor }) => {
      const html = editor.isEmpty ? "" : editor.getHTML();
      lastHtml.current = html;
      onChangeRef.current(html);
    },
  });

  async function insertFiles(pos: number, files: File[]) {
    for (const file of files) {
      try {
        const src = await uploadImage(file);
        editor
          ?.chain()
          .focus()
          .insertContentAt(pos, {
            type: "image",
            attrs: { src, alt: file.name.replace(/\.\w+$/, "") },
          })
          .run();
      } catch (err) {
        toast.error(err instanceof Error ? err.message : "Upload failed.");
      }
    }
  }

  // Outside changes, e.g. picking another template, replace the content.
  useEffect(() => {
    if (!editor || value === lastHtml.current) return;
    lastHtml.current = value;
    editor.commands.setContent(toContent(value), { emitUpdate: false });
  }, [editor, value]);

  useImperativeHandle(ref, () => ({
    insertText: (text) => editor?.chain().focus().insertContent(text).run(),
  }));

  return (
    <div
      className={cn(
        "overflow-hidden rounded-md border border-input bg-background shadow-xs transition-[color,box-shadow] focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/50",
        invalid && "border-destructive ring-destructive/20",
      )}
    >
      {editor ? (
        <Toolbar editor={editor} />
      ) : (
        <div className="h-11 border-b border-border bg-muted/40" />
      )}
      <div className="max-h-[60vh] overflow-y-auto px-4 py-3">
        <EditorContent editor={editor} />
      </div>
    </div>
  );
});

function Toolbar({ editor }: { editor: Editor }) {
  const state = useEditorState({
    editor,
    selector: ({ editor: e }) => ({
      block: e.isActive("heading", { level: 1 })
        ? "h1"
        : e.isActive("heading", { level: 2 })
          ? "h2"
          : e.isActive("heading", { level: 3 })
            ? "h3"
            : "p",
      bold: e.isActive("bold"),
      italic: e.isActive("italic"),
      underline: e.isActive("underline"),
      strike: e.isActive("strike"),
      bullet: e.isActive("bulletList"),
      ordered: e.isActive("orderedList"),
      quote: e.isActive("blockquote"),
      link: e.isActive("link"),
      image: e.isActive("image"),
      align: e.isActive({ textAlign: "center" })
        ? "center"
        : e.isActive({ textAlign: "right" })
          ? "right"
          : "left",
      color: (e.getAttributes("textStyle")["color"] as string | undefined) ?? null,
      canUndo: e.can().undo(),
      canRedo: e.can().redo(),
    }),
  });
  const chain = () => editor.chain().focus();

  return (
    <div className="flex flex-wrap items-center gap-0.5 border-b border-border bg-muted/40 px-1.5 py-1.5">
      <Select
        value={state.block}
        onValueChange={(v) => {
          if (v === "p") chain().setParagraph().run();
          else
            chain()
              .setHeading({ level: Number(v[1]) as 1 | 2 | 3 })
              .run();
        }}
      >
        <SelectTrigger className="h-8 w-[8.5rem] bg-background text-xs" aria-label="Text style">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="p">Normal text</SelectItem>
          <SelectItem value="h1">
            <span className="text-lg font-bold">Heading 1</span>
          </SelectItem>
          <SelectItem value="h2">
            <span className="text-base font-bold">Heading 2</span>
          </SelectItem>
          <SelectItem value="h3">
            <span className="text-sm font-bold">Heading 3</span>
          </SelectItem>
        </SelectContent>
      </Select>
      <Divider />
      <Tool label="Bold (Ctrl+B)" active={state.bold} onClick={() => chain().toggleBold().run()}>
        <Bold />
      </Tool>
      <Tool
        label="Italic (Ctrl+I)"
        active={state.italic}
        onClick={() => chain().toggleItalic().run()}
      >
        <Italic />
      </Tool>
      <Tool
        label="Underline (Ctrl+U)"
        active={state.underline}
        onClick={() => chain().toggleUnderline().run()}
      >
        <Underline />
      </Tool>
      <Tool
        label="Strikethrough"
        active={state.strike}
        onClick={() => chain().toggleStrike().run()}
      >
        <Strikethrough />
      </Tool>
      <ColorPicker
        current={state.color}
        onPick={(c) => (c ? chain().setColor(c).run() : chain().unsetColor().run())}
      />
      <Divider />
      <Tool
        label="Align left"
        active={state.align === "left" && !state.image}
        onClick={() => alignTo(editor, "left")}
      >
        <AlignLeft />
      </Tool>
      <Tool
        label="Align centre"
        active={state.align === "center"}
        onClick={() => alignTo(editor, "center")}
      >
        <AlignCenter />
      </Tool>
      <Tool
        label="Align right"
        active={state.align === "right"}
        onClick={() => alignTo(editor, "right")}
      >
        <AlignRight />
      </Tool>
      <Divider />
      <Tool
        label="Bulleted list"
        active={state.bullet}
        onClick={() => chain().toggleBulletList().run()}
      >
        <List />
      </Tool>
      <Tool
        label="Numbered list"
        active={state.ordered}
        onClick={() => chain().toggleOrderedList().run()}
      >
        <ListOrdered />
      </Tool>
      <Tool label="Quote" active={state.quote} onClick={() => chain().toggleBlockquote().run()}>
        <Quote />
      </Tool>
      <Tool label="Divider line" onClick={() => chain().setHorizontalRule().run()}>
        <Minus />
      </Tool>
      <Divider />
      <LinkButton
        editor={editor}
        active={state.link || (state.image && !!editor.getAttributes("image")["href"])}
      />
      <ImageButton editor={editor} editing={state.image} />
      <Divider />
      <Tool label="Clear formatting" onClick={() => chain().unsetAllMarks().clearNodes().run()}>
        <RemoveFormatting />
      </Tool>
      <Tool label="Undo (Ctrl+Z)" disabled={!state.canUndo} onClick={() => chain().undo().run()}>
        <Undo2 />
      </Tool>
      <Tool label="Redo (Ctrl+Y)" disabled={!state.canRedo} onClick={() => chain().redo().run()}>
        <Redo2 />
      </Tool>
    </div>
  );
}

function alignTo(editor: Editor, align: ImageAlign) {
  if (editor.isActive("image")) editor.chain().focus().updateAttributes("image", { align }).run();
  else editor.chain().focus().setTextAlign(align).run();
}

const Divider = () => <span className="mx-1 h-5 w-px bg-border" aria-hidden />;

const Tool = forwardRef<
  HTMLButtonElement,
  Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children"> & {
    label: string;
    active?: boolean;
    children: ReactNode;
  }
>(function Tool({ label, active, disabled, onClick, children, ...rest }, ref) {
  return (
    <button
      ref={ref}
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={active}
      disabled={disabled}
      // Keep the text selection while clicking the toolbar.
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
      className={cn(
        "inline-flex h-8 w-8 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-background hover:text-foreground disabled:pointer-events-none disabled:opacity-40 [&_svg]:h-4 [&_svg]:w-4",
        active && "bg-background text-primary shadow-xs ring-1 ring-border",
      )}
      {...rest}
    >
      {children}
    </button>
  );
});

function ColorPicker({
  current,
  onPick,
}: {
  current: string | null;
  onPick: (color: string | null) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Tool label="Text colour" active={!!current}>
          <span className="relative">
            <Palette />
            <span
              className="absolute -bottom-1 left-0 h-[3px] w-full rounded-full"
              style={{ background: current ?? "currentColor" }}
            />
          </span>
        </Tool>
      </PopoverTrigger>
      <PopoverContent className="w-auto p-3" onOpenAutoFocus={(e) => e.preventDefault()}>
        <div className="grid grid-cols-5 gap-1.5">
          {COLORS.map((c) => (
            <button
              key={c}
              type="button"
              title={c}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                onPick(c);
                setOpen(false);
              }}
              className={cn(
                "h-7 w-7 rounded-md border border-black/10 transition-transform hover:scale-110",
                current === c && "ring-2 ring-ring ring-offset-1",
              )}
              style={{ background: c }}
            />
          ))}
        </div>
        <div className="mt-3 flex items-center justify-between gap-2">
          <label className="flex items-center gap-2 text-xs text-muted-foreground">
            Custom
            <input
              type="color"
              className="h-7 w-10 cursor-pointer rounded border border-border bg-transparent"
              value={current ?? "#111827"}
              onChange={(e) => onPick(e.target.value)}
            />
          </label>
          <Button
            variant="ghost"
            size="sm"
            className="h-7 text-xs"
            onClick={() => {
              onPick(null);
              setOpen(false);
            }}
          >
            Default
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}

/** Adds, changes or removes a link on the selected text — or on the selected image. */
function LinkButton({ editor, active }: { editor: Editor; active: boolean }) {
  const [open, setOpen] = useState(false);
  const [url, setUrl] = useState("");
  const [text, setText] = useState("");
  const onImage = editor.isActive("image");
  const hasSelection = !editor.state.selection.empty;

  function openPanel(next: boolean) {
    if (next) {
      setUrl(
        (onImage ? editor.getAttributes("image")["href"] : editor.getAttributes("link")["href"]) ??
          "",
      );
      setText("");
    }
    setOpen(next);
  }

  function apply() {
    const href = normaliseUrl(url);
    if (onImage) {
      editor
        .chain()
        .focus()
        .updateAttributes("image", { href: href || null })
        .run();
    } else if (!href) {
      editor.chain().focus().extendMarkRange("link").unsetLink().run();
    } else if (hasSelection || editor.isActive("link")) {
      editor.chain().focus().extendMarkRange("link").setLink({ href }).run();
    } else {
      // Nothing selected: insert the link text (or the address itself).
      const label = text.trim() || url.trim();
      editor
        .chain()
        .focus()
        .insertContent({ type: "text", text: label, marks: [{ type: "link", attrs: { href } }] })
        .unsetMark("link")
        .insertContent(" ")
        .run();
    }
    setOpen(false);
  }

  function remove() {
    if (onImage) editor.chain().focus().updateAttributes("image", { href: null }).run();
    else editor.chain().focus().extendMarkRange("link").unsetLink().run();
    setOpen(false);
  }

  return (
    <Popover open={open} onOpenChange={openPanel}>
      <PopoverTrigger asChild>
        <Tool label={onImage ? "Link the image" : "Add link"} active={active}>
          <Link2 />
        </Tool>
      </PopoverTrigger>
      <PopoverContent className="w-80 space-y-3" align="start">
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            apply();
          }}
        >
          <p className="text-sm font-medium">
            {onImage ? "Link for this image" : active ? "Edit link" : "Add a link"}
          </p>
          <div className="space-y-1.5">
            <Label htmlFor="rte-link-url" className="text-xs">
              Web address, email or merge field
            </Label>
            <Input
              id="rte-link-url"
              autoFocus
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="https://example.com or {{website}}"
            />
          </div>
          {!onImage && !hasSelection && !active && (
            <div className="space-y-1.5">
              <Label htmlFor="rte-link-text" className="text-xs">
                Text to show
              </Label>
              <Input
                id="rte-link-text"
                value={text}
                onChange={(e) => setText(e.target.value)}
                placeholder="e.g. Book a free call"
              />
            </div>
          )}
          <div className="flex items-center justify-between gap-2">
            {active ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="text-destructive"
                onClick={remove}
              >
                <Link2Off className="h-3.5 w-3.5" /> Remove link
              </Button>
            ) : (
              <span />
            )}
            <Button type="submit" size="sm" disabled={!url.trim() && !active}>
              {active ? "Update" : "Add link"}
            </Button>
          </div>
        </form>
      </PopoverContent>
    </Popover>
  );
}

/** Inserts an image (upload or web address), or edits the selected one: size, alignment, alt text, link. */
function ImageButton({ editor, editing }: { editor: Editor; editing: boolean }) {
  const [open, setOpen] = useState(false);
  const [src, setSrc] = useState("");
  const [alt, setAlt] = useState("");
  const [href, setHref] = useState("");
  const [width, setWidth] = useState("100%");
  const [uploading, setUploading] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  function openPanel(next: boolean) {
    if (next) {
      const attrs = editing ? editor.getAttributes("image") : {};
      setSrc((attrs["src"] as string) ?? "");
      setAlt((attrs["alt"] as string) ?? "");
      setHref((attrs["href"] as string) ?? "");
      setWidth((attrs["width"] as string) ?? "100%");
    }
    setOpen(next);
  }

  async function pickFile(file: File | undefined) {
    if (!file) return;
    setUploading(true);
    try {
      setSrc(await uploadImage(file));
      if (!alt) setAlt(file.name.replace(/\.\w+$/, "").replace(/[-_]+/g, " "));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Upload failed.");
    } finally {
      setUploading(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  }

  function apply() {
    const attrs = {
      src: src.trim(),
      alt: alt.trim() || null,
      href: normaliseUrl(href) || null,
      width,
    };
    if (!attrs.src) return;
    if (editing) editor.chain().focus().updateAttributes("image", attrs).run();
    else
      editor
        .chain()
        .focus()
        .insertContent({ type: "image", attrs: { ...attrs, align: "center" } })
        .run();
    setOpen(false);
  }

  return (
    <Popover open={open} onOpenChange={openPanel}>
      <PopoverTrigger asChild>
        <Tool label={editing ? "Edit image" : "Insert image"} active={editing}>
          <ImagePlus />
        </Tool>
      </PopoverTrigger>
      <PopoverContent className="w-80" align="start">
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            apply();
          }}
        >
          <p className="text-sm font-medium">{editing ? "Image settings" : "Insert an image"}</p>
          <input
            ref={fileRef}
            type="file"
            accept="image/png,image/jpeg,image/gif,image/webp"
            className="hidden"
            onChange={(e) => void pickFile(e.target.files?.[0])}
          />
          <Button
            type="button"
            variant="outline"
            className="w-full"
            disabled={uploading}
            onClick={() => fileRef.current?.click()}
          >
            {uploading ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Upload className="h-4 w-4" />
            )}
            {src ? "Replace with a file from this computer" : "Upload from this computer"}
          </Button>
          {src && (
            <img
              src={src}
              alt=""
              className="max-h-28 w-full rounded-md border border-border bg-muted object-contain"
            />
          )}
          <div className="space-y-1.5">
            <Label htmlFor="rte-img-src" className="text-xs">
              …or image address
            </Label>
            <Input
              id="rte-img-src"
              value={src}
              onChange={(e) => setSrc(e.target.value)}
              placeholder="https://example.com/banner.png"
            />
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div className="space-y-1.5">
              <Label className="text-xs">Size</Label>
              <Select value={width} onValueChange={setWidth}>
                <SelectTrigger className="h-8 w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {IMAGE_SIZES.map((s) => (
                    <SelectItem key={s.value} value={s.value}>
                      {s.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="rte-img-alt" className="text-xs">
                Description
              </Label>
              <Input
                id="rte-img-alt"
                className="h-8"
                value={alt}
                onChange={(e) => setAlt(e.target.value)}
                placeholder="Company logo"
              />
            </div>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="rte-img-href" className="text-xs">
              Link when clicked <span className="text-muted-foreground">(optional)</span>
            </Label>
            <Input
              id="rte-img-href"
              value={href}
              onChange={(e) => setHref(e.target.value)}
              placeholder="https://example.com or {{website}}"
            />
          </div>
          <div className="flex justify-end gap-2">
            {editing && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="mr-auto text-destructive"
                onClick={() => {
                  editor.chain().focus().deleteSelection().run();
                  setOpen(false);
                }}
              >
                Remove image
              </Button>
            )}
            <Button type="submit" size="sm" disabled={!src.trim() || uploading}>
              {editing ? "Update" : "Insert"}
            </Button>
          </div>
        </form>
      </PopoverContent>
    </Popover>
  );
}
