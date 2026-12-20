import React, { Component } from 'react';
import PropTypes from 'prop-types';
import c from 'classnames';
import {I18nContext} from '../../../utils/i18n';
import WizardHeader from '../../../components/WizardHeader';
import './select-rescan-strategy.scss';

const YEAR = 'year';
const FULL = 'full';
const HEIGHT = 'height';
const GENESIS_DATE = Date.UTC(2020, 1, 3);
const BLOCKS_PER_DAY = 144;
const SAFETY_BUFFER_DAYS = 45;
const FIRST_YEAR = 2020;

function getYearOptions() {
  const currentYear = new Date().getFullYear();
  const years = [];

  for (let year = currentYear; year >= FIRST_YEAR; year--) {
    years.push(year);
  }

  return years;
}

function heightFromYear(year) {
  const selected = Date.UTC(year, 0, 1);
  const buffered = selected - SAFETY_BUFFER_DAYS * 24 * 60 * 60 * 1000;
  const days = Math.floor((buffered - GENESIS_DATE) / (24 * 60 * 60 * 1000));
  return Math.max(0, days * BLOCKS_PER_DAY);
}

export default class SelectRescanStrategy extends Component {
  static propTypes = {
    currentStep: PropTypes.number.isRequired,
    totalSteps: PropTypes.number.isRequired,
    onBack: PropTypes.func.isRequired,
    onNext: PropTypes.func.isRequired,
    onCancel: PropTypes.func.isRequired,
    isLoading: PropTypes.bool,
  };

  static defaultProps = {
    isLoading: false,
  };

  static contextType = I18nContext;

  state = {
    mode: FULL,
    year: '',
    height: '',
  };

  getRescanHeight() {
    if (this.state.mode === FULL) {
      return 0;
    }

    if (this.state.mode === HEIGHT) {
      return Number(this.state.height);
    }

    return heightFromYear(this.state.year);
  }

  isValid() {
    const {mode, year, height} = this.state;
    if (mode === FULL) return true;
    if (mode === YEAR) return getYearOptions().includes(year);
    return mode === HEIGHT && /^\d+$/.test(height) && Number(height) <= 0xffffffff;
  }

  onSubmit = () => {
    if (this.props.isLoading || !this.isValid()) {
      return;
    }

    this.props.onNext(this.getRescanHeight());
  };

  renderOption(mode, title, body, children) {
    const selected = this.state.mode === mode;

    return (
      <div className={c('select-rescan-strategy__option', {
        'select-rescan-strategy__option--selected': selected,
      })}>
        <label className="select-rescan-strategy__choice">
          <input type="radio" name="scan-mode" value={mode} checked={selected}
            onChange={() => this.setState({mode})} />
          <span className="select-rescan-strategy__option-copy">
            <span className="select-rescan-strategy__option-title">{title}</span>
            <span className="select-rescan-strategy__option-body">{body}</span>
          </span>
        </label>
        {selected && children}
      </div>
    );
  }

  renderYearSelect() {
    return (
      <label className="select-rescan-strategy__field">
        <span>{this.context.t('recoveryYearLabel')}</span>
        <select
          value={this.state.year}
          onChange={e => this.setState({year: Number(e.target.value)})}
        >
          <option value="" disabled>{this.context.t('recoveryYearPrompt')}</option>
          {getYearOptions().map(year => (
            <option key={year} value={year}>{year}</option>
          ))}
        </select>
      </label>
    );
  }

  renderHeightInput() {
    return (
      <label className="select-rescan-strategy__field">
        <span>{this.context.t('recoveryHeightLabel')}</span>
        <input
          type="text"
          inputMode="numeric"
          value={this.state.height}
          onChange={e => this.setState({height: e.target.value})}
          placeholder="0"
        />
      </label>
    );
  }

  render() {
    const {t} = this.context;
    const {currentStep, totalSteps, onBack, onCancel, isLoading} = this.props;

    return (
      <div className="select-rescan-strategy">
        <WizardHeader
          currentStep={currentStep}
          totalSteps={totalSteps}
          onBack={onBack}
          onCancel={onCancel}
        />
        <div className="select-rescan-strategy__content">
          <div className="select-rescan-strategy__header-text">
            {t('recoveryHistory')}
          </div>
          <div className="select-rescan-strategy__body-text">
            {t('recoveryIntro')}
          </div>
          <div className="select-rescan-strategy__options">
            {this.renderOption(FULL, t('recoveryFull'), t('recoveryFullHint'))}
            {this.renderOption(YEAR, t('recoveryYear'), t('recoveryYearHint'), this.renderYearSelect())}
            {this.renderOption(HEIGHT, t('recoveryHeight'), t('recoveryHeightHint'), this.renderHeightInput())}
          </div>
        </div>
        <div className="select-rescan-strategy__footer">
          <button
            className="extension_cta_button create_cta"
            onClick={this.onSubmit}
            disabled={isLoading || !this.isValid()}
          >
            {isLoading ? t('recoveryBusy') : t('recoveryRestore')}
          </button>
        </div>
      </div>
    );
  }
}
