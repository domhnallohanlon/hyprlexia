import { App, Modal, Notice, Plugin, PluginSettingTab, Setting, setIcon, Scope, MarkdownView } from 'obsidian';

interface SpeedReaderSettings {
	defaultWpm: number;
	showRibbonIcon: boolean;
	devMode: boolean;
	jumpForwardStep: number;
	jumpBackStep: number;
	bgOpacity: number;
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
		this.devLog("Plugin Loaded Successfully");
		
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
		if (!activeView) {
			new Notice("No active Markdown note found.");
			return;
		}

		const editor = activeView.editor;
		const cursor = editor.getCursor();
		
		let text = editor.getSelection();
		if (!text) {
			text = editor.getRange(cursor, { line: editor.lineCount(), ch: 0 });
			this.devLog("No selection: Starting from cursor.");
		}

		const filePath = activeView.file?.path || "unsaved";
		new SpeedReaderModal(this.app, text, filePath, this).open();
	}

	async loadSettings() {
		// This merge ensures that even if your data.json is old, new keys are added from defaults
		this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData());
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
	plugin: SpeedReaderPlugin;
	
	wordDisplay: HTMLElement;
	progressBar: HTMLElement;
	timeRemainingDisplay: HTMLElement;

	constructor(app: App, text: string, filePath: string, plugin: SpeedReaderPlugin) {
		super(app);
		this.plugin = plugin;
		this.wpm = plugin.settings.defaultWpm || 300;
		this.filePath = filePath;
		
		let cleanedText = text
			.replace(/!\[\[.*?\]\]/g, '')
			.replace(/!\[.*?\]\(.*?\)/g, '')
			.replace(/—/g, '— ')
			.replace(/\[\[(?:.*\|)?(.*?)\]\]/g, '$1') 
			.replace(/\[(.*?)\]\(.*?\)/g, '$1')
			.replace(/[#*_~`]/g, '');

		this.words = cleanedText.split(/\s+/).filter(word => word.length > 0);
		
		this.scope = new Scope(this.app.scope);
		this.scope.register([], ' ', () => this.togglePlay());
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
			const opacity = this.plugin.settings.bgOpacity ?? 0.98;
			this.modalEl.parentElement.style.backgroundColor = `rgba(0, 0, 0, ${opacity})`;
		}
		this.modalEl.style.width = "900px";

		if (this.plugin.settings.showTimeRemaining) {
			this.timeRemainingDisplay = contentEl.createEl("div", {
				attr: { style: "text-align: right; opacity: 0.4; font-size: 12px; font-family: monospace; margin-bottom: -20px;" }
			});
		}

		this.wordDisplay = contentEl.createEl("div", {
			attr: { style: "font-size: 84px; text-align: center; margin: 120px 0; font-weight: bold; color: white; white-space: nowrap; overflow: hidden; font-family: sans-serif;" }
		});

		this.displayCurrentWord();

		const progressContainer = contentEl.createEl("div", { attr: { style: "width: 100%; height: 4px; background: #333; margin-bottom: 40px;" } });
		this.progressBar = progressContainer.createEl("div", { attr: { style: "width: 0%; height: 100%; background: var(--text-accent); transition: width 0.2s;" } });

		this.updateUi();
	}

	displayCurrentWord() {
		const word = this.words[this.index] || "";
		if (!word) return;
		const pivotIndex = Math.floor(word.length / 2);
		this.wordDisplay.empty();
		this.wordDisplay.createSpan({ text: word.substring(0, pivotIndex) });
		this.wordDisplay.createSpan({ text: word.substring(pivotIndex, pivotIndex + 1), attr: { style: "color: var(--text-accent);" } });
		this.wordDisplay.createSpan({ text: word.substring(pivotIndex + 1) });
	}

	jumpWords(offset: number) {
		this.index = Math.min(Math.max(this.index + offset, 0), this.words.length - 1);
		this.displayCurrentWord();
		this.updateUi();
	}

	adjustWpm(delta: number) {
		this.wpm = Math.min(Math.max(this.wpm + delta, 100), 1500);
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
			this.plugin.settings.stats.uniqueArticlesFinished++;
		}
		new Notice("Article Complete!");
		await this.plugin.saveSettings();
	}

	stopReading() {
		if (this.interval) { clearTimeout(this.interval); this.interval = null; }
	}

	async onClose() {
		this.stopReading();
		this.plugin.settings.stats.totalWordsRead += this.index;
		await this.plugin.saveSettings();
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
				.setValue((this.plugin.settings.defaultWpm || 300).toString())
				.onChange(async (v) => {
					this.plugin.settings.defaultWpm = parseInt(v) || 300;
					await this.plugin.saveSettings();
				}));

		new Setting(containerEl)
			.setName('Enable Sentence Pause')
			.addToggle(t => t.setValue(this.plugin.settings.enableSentencePause ?? true).onChange(async v => { 
				this.plugin.settings.enableSentencePause = v; 
				await this.plugin.saveSettings(); 
			}));

		new Setting(containerEl)
			.setName('Show Time Remaining')
			.addToggle(t => t.setValue(this.plugin.settings.showTimeRemaining ?? true).onChange(async v => { 
				this.plugin.settings.showTimeRemaining = v; 
				await this.plugin.saveSettings(); 
			}));

		containerEl.createEl('h2', { text: 'Navigation' });

		new Setting(containerEl)
			.setName('Jump Forward (Right Arrow)')
			.addText(t => t.setValue((this.plugin.settings.jumpForwardStep ?? 5).toString()).onChange(async v => {
				this.plugin.settings.jumpForwardStep = parseInt(v) || 5;
				await this.plugin.saveSettings();
			}));

		new Setting(containerEl)
			.setName('Jump Backward (Left Arrow)')
			.addText(t => t.setValue((this.plugin.settings.jumpBackStep ?? 10).toString()).onChange(async v => {
				this.plugin.settings.jumpBackStep = parseInt(v) || 10;
				await this.plugin.saveSettings();
			}));

		containerEl.createEl('h2', { text: 'Appearance' });

		new Setting(containerEl)
			.setName('Background Opacity')
			.setDesc('Enter a value between 0.0 and 1.0 (e.g., 0.85)')
			.addText(text => text
				.setValue((this.plugin.settings.bgOpacity ?? 0.98).toString())
				.onChange(async (v) => {
					let val = parseFloat(v);
					if (isNaN(val)) val = 0.98;
					// Sanitize range
					this.plugin.settings.bgOpacity = Math.min(Math.max(val, 0), 1);
					await this.plugin.saveSettings();
				}));

		new Setting(containerEl)
			.setName('Show Ribbon Icon')
			.addToggle(t => t.setValue(this.plugin.settings.showRibbonIcon ?? true).onChange(async v => {
				this.plugin.settings.showRibbonIcon = v;
				await this.plugin.saveSettings();
				this.plugin.refreshRibbonIcon();
			}));

		containerEl.createEl('h2', { text: 'Reading Stats' });
		const s = this.plugin.settings.stats;
		const table = containerEl.createEl('table', { attr: { style: 'width: 100%; text-align: left; border-collapse: collapse; margin-bottom: 10px;' } });
		
		const addStat = (label: string, val: string) => {
			const tr = table.createEl('tr', { attr: { style: 'border-bottom: 1px solid var(--background-modifier-border);' } });
			tr.createEl('td', { text: label, attr: { style: 'padding: 8px 0;' } });
			tr.createEl('td', { text: val, attr: { style: 'padding: 8px 0; font-weight: bold; text-align: right;' } });
		};

		addStat('Total Words Read', (s.totalWordsRead ?? 0).toLocaleString());
		addStat('Unique Articles Finished', (s.uniqueArticlesFinished ?? 0).toString());

		new Setting(containerEl).addButton(b => b.setButtonText("Reset Stats").setWarning().onClick(async () => {
			this.plugin.settings.stats = { totalWordsRead: 0, uniqueArticlesFinished: 0 };
			this.plugin.settings.finishedArticles = [];
			await this.plugin.saveSettings();
			this.display();
		}));

		containerEl.createEl('h2', { text: 'Debug' });
		new Setting(containerEl).setName('Dev Mode').addToggle(t => t.setValue(this.plugin.settings.devMode ?? false).onChange(async v => { this.plugin.settings.devMode = v; await this.plugin.saveSettings(); }));
	}
}