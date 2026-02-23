import { App, Modal, Notice, Plugin, PluginSettingTab, Setting, setIcon, Scope, MarkdownView, Editor } from 'obsidian';

interface SpeedReaderSettings {
	defaultWpm: number;
	showRibbonIcon: boolean;
	devMode: boolean;
	jumpForwardStep: number;
	jumpBackStep: number;
	bgOpacity: number;
	accentColor: string; // New
	enableSentencePause: boolean;
	showTimeRemaining: boolean;
	finishedArticles: string[]; 
	stats: {
		totalWordsRead: number;
		uniqueArticlesFinished: number;
	};
}

const DEFAULT_SETTINGS: SpeedReaderSettings = {
	defaultWpm: 300,
	showRibbonIcon: true,
	devMode: false,
	jumpForwardStep: 5,
	jumpBackStep: 10,
	bgOpacity: 0.98,
	accentColor: '#7b68ee', // Default Obsidian-ish purple
	enableSentencePause: true,
	showTimeRemaining: true,
	finishedArticles: [],
	stats: {
		totalWordsRead: 0,
		uniqueArticlesFinished: 0,
	}
}

export default class SpeedReaderPlugin extends Plugin {
	settings: SpeedReaderSettings;
	ribbonIconEl: HTMLElement | null = null;

	async onload() {
		await this.loadSettings();
		this.addSettingTab(new SpeedReaderSettingTab(this.app, this));
		this.refreshRibbonIcon();

		this.addCommand({
			id: 'open-speed-reader',
			name: 'Open Speed Reader',
			callback: () => this.runSpeedReader()
		});
	}

	devLog(message: string) {
		if (this.settings.devMode) console.log(`[SpeedReader Dev] ${message}`);
	}

	refreshRibbonIcon() {
		if (this.settings.showRibbonIcon) {
			if (!this.ribbonIconEl) this.ribbonIconEl = this.addRibbonIcon('book-open', 'Speed Reader', () => this.runSpeedReader());
		} else if (this.ribbonIconEl) {
			this.ribbonIconEl.remove();
			this.ribbonIconEl = null;
		}
	}

	runSpeedReader() {
		const activeView = this.app.workspace.getActiveViewOfType(MarkdownView);
		if (!activeView) return;

		const editor = activeView.editor;
		const cursor = editor.getCursor();
		const selection = editor.getSelection();
		
		const startOffset = selection ? editor.posToOffset(editor.getCursor('from')) : editor.posToOffset(cursor);
		const text = selection || editor.getRange(cursor, { line: editor.lineCount(), ch: 0 });

		const filePath = activeView.file?.path || "unsaved";
		new SpeedReaderModal(this.app, text, filePath, startOffset, editor, this).open();
	}

	async loadSettings() {
		const loadedData = await this.loadData();
		this.settings = Object.assign({}, DEFAULT_SETTINGS, loadedData);
		
		// Anti-NaN Patch: Ensure stats are numbers
		if (!this.settings.stats) this.settings.stats = { ...DEFAULT_SETTINGS.stats };
		if (isNaN(this.settings.stats.totalWordsRead)) this.settings.stats.totalWordsRead = 0;
		if (isNaN(this.settings.stats.uniqueArticlesFinished)) this.settings.stats.uniqueArticlesFinished = 0;
	}

	async saveSettings() {
		await this.saveData(this.settings);
	}
}

class SpeedReaderModal extends Modal {
	words: string[];
	index: number = 0;
	interval: any = null;
	wpm: number;
	filePath: string;
	startOffset: number;
	editor: Editor;
	plugin: SpeedReaderPlugin;
	
	wordDisplay: HTMLElement;
	progressBar: HTMLElement;
	timeRemainingDisplay: HTMLElement;
	playPauseBtn: HTMLElement;

	constructor(app: App, text: string, filePath: string, startOffset: number, editor: Editor, plugin: SpeedReaderPlugin) {
		super(app);
		this.plugin = plugin;
		this.wpm = this.plugin.settings.defaultWpm || 300;
		this.filePath = filePath;
		this.startOffset = startOffset;
		this.editor = editor;
		this.words = text.split(/\s+/).filter(word => word.length > 0);
		
		this.scope = new Scope(this.app.scope);
		this.scope.register([], ' ', (e) => { e.preventDefault(); this.togglePlay(); });
		this.scope.register([], 'ArrowUp', () => this.adjustWpm(25));
		this.scope.register([], 'ArrowDown', () => this.adjustWpm(-25));
		this.scope.register([], 'ArrowLeft', () => this.jumpWords(-(this.plugin.settings.jumpBackStep || 10)));
		this.scope.register([], 'ArrowRight', () => this.jumpWords(this.plugin.settings.jumpForwardStep || 5));
		this.scope.register([], 'Escape', () => this.close());
	}

	onOpen() {
		const { contentEl } = this;
		contentEl.empty();

		if (this.modalEl.parentElement) {
			this.modalEl.parentElement.style.backgroundColor = `rgba(0, 0, 0, ${this.plugin.settings.bgOpacity || 0.98})`;
		}
		this.modalEl.style.width = "900px";

		if (this.plugin.settings.showTimeRemaining) {
			this.timeRemainingDisplay = contentEl.createEl("div", {
				attr: { style: "text-align: right; opacity: 0.4; font-size: 12px; font-family: monospace; margin-bottom: -20px; height: 1.2em;" }
			});
		}

		this.wordDisplay = contentEl.createEl("div", {
			attr: { style: "font-size: 84px; text-align: center; margin: 100px 0; font-weight: bold; color: white; white-space: nowrap; overflow: hidden; font-family: sans-serif; min-height: 1.2em; line-height: 1.2em;" }
		});

		this.displayCurrentWord();

		const progressContainer = contentEl.createEl("div", { attr: { style: "width: 100%; height: 4px; background: #333; margin-bottom: 30px;" } });
		this.progressBar = progressContainer.createEl("div", { attr: { style: "width: 0%; height: 100%; background: " + this.plugin.settings.accentColor + "; transition: width 0.2s;" } });

		const controlContainer = contentEl.createEl("div", { attr: { style: "display: flex; justify-content: center; opacity: 0.5;" } });
		this.playPauseBtn = controlContainer.createEl("button", { attr: { style: "width: 50px; height: 50px; border-radius: 50%; display: flex; align-items: center; justify-content: center; background: transparent; border: 1px solid white;" } });
		setIcon(this.playPauseBtn, "play");
		this.playPauseBtn.onclick = () => this.togglePlay();

		this.updateUi();
	}

	displayCurrentWord() {
		const rawWord = this.words[this.index] || "";
		if (!rawWord) { this.wordDisplay.setText("\u00A0"); return; }

		const word = rawWord.replace(/[#*_~`]/g, '');
		const pivotIndex = Math.floor(word.length / 2);
		
		this.wordDisplay.empty();
		this.wordDisplay.createSpan({ text: word.substring(0, pivotIndex) });
		this.wordDisplay.createSpan({ text: word.substring(pivotIndex, pivotIndex + 1), attr: { style: "color: " + this.plugin.settings.accentColor + ";" } });
		this.wordDisplay.createSpan({ text: word.substring(pivotIndex + 1) });
	}

	jumpWords(offset: number) {
		this.index = Math.min(Math.max(this.index + offset, 0), this.words.length - 1);
		this.displayCurrentWord();
		this.updateUi();
	}

	adjustWpm(delta: number) {
		this.wpm = Math.min(Math.max(this.wpm + delta, 50), 2000);
		this.updateUi();
		if (this.interval) { this.stopReading(); this.startReading(); }
	}

	updateUi() {
		const progress = (this.index / this.words.length) * 100;
		if (this.progressBar) this.progressBar.style.width = `${progress}%`;

		if (this.timeRemainingDisplay) {
			const remainingWords = this.words.length - this.index;
			const totalSeconds = Math.floor((remainingWords / this.wpm) * 60);
			const m = Math.floor(totalSeconds / 60);
			const s = totalSeconds % 60;
			this.timeRemainingDisplay.setText(totalSeconds < 60 ? `${totalSeconds}s remaining` : `${m}m ${s}s remaining`);
		}
	}

	togglePlay() {
		this.interval ? this.stopReading() : this.startReading();
		setIcon(this.playPauseBtn, this.interval ? "pause" : "play");
	}

	startReading() {
		const baseMs = 60000 / this.wpm;
		const nextWord = () => {
			if (this.index < this.words.length) {
				const word = this.words[this.index];
				this.displayCurrentWord();
				let delay = baseMs;
				if (this.plugin.settings.enableSentencePause && /[.!?:]/.test(word)) delay = baseMs * 1.6;
				this.index++;
				this.updateUi();
				this.interval = setTimeout(nextWord, delay);
			} else {
				this.handleFinish();
			}
		};
		this.interval = setTimeout(nextWord, baseMs);
	}

	async handleFinish() {
		this.stopReading();
		if (!this.plugin.settings.finishedArticles.includes(this.filePath)) {
			this.plugin.settings.finishedArticles.push(this.filePath);
			this.plugin.settings.stats.uniqueArticlesFinished = (this.plugin.settings.stats.uniqueArticlesFinished || 0) + 1;
		}
		new Notice("Article Complete!");
		await this.plugin.saveSettings();
		setIcon(this.playPauseBtn, "play");
	}

	stopReading() {
		if (this.interval) { clearTimeout(this.interval); this.interval = null; }
	}

	async onClose() {
		this.stopReading();
		this.plugin.settings.stats.totalWordsRead = (this.plugin.settings.stats.totalWordsRead || 0) + this.index;
		await this.plugin.saveSettings();

		const textToCurrent = this.words.slice(0, this.index).join(" ");
		const newPos = this.editor.offsetToPos(this.startOffset + textToCurrent.length);
		this.editor.setCursor(newPos);
		this.editor.focus();
		this.contentEl.empty();
	}
}

class SpeedReaderSettingTab extends PluginSettingTab {
	plugin: SpeedReaderPlugin;
	constructor(app: App, plugin: SpeedReaderPlugin) { super(app, plugin); this.plugin = plugin; }

	display(): void {
		const { containerEl } = this;
		containerEl.empty();

		containerEl.createEl('h2', { text: 'Reading Controls' });
		
		new Setting(containerEl)
			.setName('Default WPM')
			.addText(text => text
				.setValue(this.plugin.settings.defaultWpm.toString())
				.onChange(async (v) => {
					this.plugin.settings.defaultWpm = Math.floor(parseInt(v)) || 300;
					await this.plugin.saveSettings();
				}))
			.addExtraButton(b => b.setIcon('plus').onClick(() => { this.plugin.settings.defaultWpm += 25; this.plugin.saveSettings(); this.display(); }))
			.addExtraButton(b => b.setIcon('minus').onClick(() => { this.plugin.settings.defaultWpm = Math.max(25, this.plugin.settings.defaultWpm - 25); this.plugin.saveSettings(); this.display(); }));

		containerEl.createEl('h3', { text: 'Navigation' });
		
		new Setting(containerEl)
			.setName('Jump Forward Step')
			.addText(t => t.setValue(this.plugin.settings.jumpForwardStep.toString()).onChange(async v => {
				this.plugin.settings.jumpForwardStep = Math.floor(parseInt(v)) || 5;
				await this.plugin.saveSettings();
			}))
			.addExtraButton(b => b.setIcon('plus').onClick(() => { this.plugin.settings.jumpForwardStep++; this.plugin.saveSettings(); this.display(); }))
			.addExtraButton(b => b.setIcon('minus').onClick(() => { this.plugin.settings.jumpForwardStep = Math.max(1, this.plugin.settings.jumpForwardStep - 1); this.plugin.saveSettings(); this.display(); }));

		new Setting(containerEl)
			.setName('Jump Backward Step')
			.addText(t => t.setValue(this.plugin.settings.jumpBackStep.toString()).onChange(async v => {
				this.plugin.settings.jumpBackStep = Math.floor(parseInt(v)) || 10;
				await this.plugin.saveSettings();
			}))
			.addExtraButton(b => b.setIcon('plus').onClick(() => { this.plugin.settings.jumpBackStep++; this.plugin.saveSettings(); this.display(); }))
			.addExtraButton(b => b.setIcon('minus').onClick(() => { this.plugin.settings.jumpBackStep = Math.max(1, this.plugin.settings.jumpBackStep - 1); this.plugin.saveSettings(); this.display(); }));

		containerEl.createEl('h2', { text: 'Appearance' });

		new Setting(containerEl)
			.setName('Accent Color')
			.setDesc('Color for the pivot letter and progress bar.')
			.addColorPicker(cp => cp
				.setValue(this.plugin.settings.accentColor)
				.onChange(async (v) => {
					this.plugin.settings.accentColor = v;
					await this.plugin.saveSettings();
				}));

		new Setting(containerEl)
			.setName('Background Opacity')
			.addText(text => text
				.setValue(this.plugin.settings.bgOpacity.toString())
				.onChange(async (v) => {
					let val = parseFloat(v);
					this.plugin.settings.bgOpacity = isNaN(val) ? 0.98 : parseFloat(Math.min(Math.max(val, 0), 1).toFixed(2));
					await this.plugin.saveSettings();
				}))
			.addExtraButton(b => b.setIcon('plus').onClick(() => { 
				this.plugin.settings.bgOpacity = parseFloat(Math.min(1, this.plugin.settings.bgOpacity + 0.05).toFixed(2)); 
				this.plugin.saveSettings(); this.display(); 
			}))
			.addExtraButton(b => b.setIcon('minus').onClick(() => { 
				this.plugin.settings.bgOpacity = parseFloat(Math.max(0, this.plugin.settings.bgOpacity - 0.05).toFixed(2)); 
				this.plugin.saveSettings(); this.display(); 
			}));

		containerEl.createEl('h2', { text: 'Reading Stats' });
		const s = this.plugin.settings.stats;
		const table = containerEl.createEl('table', { attr: { style: 'width: 100%; text-align: left; border-collapse: collapse; margin-bottom: 10px;' } });
		const addStat = (label: string, val: string) => {
			const tr = table.createEl('tr', { attr: { style: 'border-bottom: 1px solid var(--background-modifier-border);' } });
			tr.createEl('td', { text: label, attr: { style: 'padding: 8px 0;' } });
			tr.createEl('td', { text: val, attr: { style: 'padding: 8px 0; font-weight: bold; text-align: right;' } });
		};
		addStat('Total Words Read', (s.totalWordsRead || 0).toLocaleString());
		addStat('Unique Articles Finished', (s.uniqueArticlesFinished || 0).toString());

		new Setting(containerEl).addButton(b => b.setButtonText("Reset Stats").setWarning().onClick(async () => {
			this.plugin.settings.stats = { totalWordsRead: 0, uniqueArticlesFinished: 0 };
			this.plugin.settings.finishedArticles = [];
			await this.plugin.saveSettings();
			this.display();
		}));
	}
}